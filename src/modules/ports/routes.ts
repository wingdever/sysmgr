import type { Route } from "../../core/types.ts";
import { ensureProject, getProject } from "../projects/store.ts";
import * as model from "./model.ts";
import * as repo from "./registry.ts";
import { buildRegistry, registryStats } from "./reconcile.ts";
import type { ClaimInput, PortProtocol } from "./types.ts";

/** ports 模块的 Controller 路由。命名空间：/api/ports/ */

const PROTOCOLS: readonly PortProtocol[] = ["tcp", "udp", "both"];

function badRequest(message: string) {
  return { status: 400, body: { error: message } } as const;
}

/** 解析并校验"登记端口"的请求体。 */
function parseClaimInput(body: unknown): ClaimInput | string {
  if (typeof body !== "object" || body === null) return "请求体必须是 JSON 对象";
  const raw = body as Record<string, unknown>;

  const port = typeof raw.port === "number" ? Math.trunc(raw.port) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "port 必须是 1..65535 的整数";

  const protocol = String(raw.protocol ?? "").toLowerCase();
  if (!PROTOCOLS.includes(protocol as PortProtocol)) return "protocol 必须是 tcp / udp / both";

  const purpose = String(raw.purpose ?? "").trim();
  if (!purpose) return "purpose（用途）不能为空";
  if (purpose.length > 200) return "purpose 过长（≤200 字符）";

  const description = typeof raw.description === "string" ? raw.description.slice(0, 2000) : "";
  const unit = typeof raw.unit === "string" && raw.unit ? raw.unit : null;
  const source = raw.source === "suggested" ? "suggested" : "manual";

  return {
    port,
    protocol: protocol as PortProtocol,
    purpose,
    description,
    unit,
    source,
    projectId: typeof raw.projectId === "number" ? raw.projectId : null,
  };
}

export const portRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/ports/listening",
    handler: async () => {
      const { entries, exposed } = await model.listListening();
      return { body: { total: entries.length, exposed, entries } };
    },
  },

  {
    // 三态对账表：实时监听 + 已登记结论 + 推断建议
    method: "GET",
    path: "/api/ports/registry",
    handler: async (ctx) => {
      const { entries } = await model.listListening();
      const registry = buildRegistry(ctx.db, entries);
      return { body: { stats: registryStats(registry), entries: registry } };
    },
  },

  {
    method: "GET",
    path: "/api/ports/known",
    handler: (ctx) => ({ body: { items: repo.listKnownPorts(ctx.db) } }),
  },

  {
    // 登记/更新某端口的用途
    method: "POST",
    path: "/api/ports/claim",
    handler: (ctx) => {
      const parsed = parseClaimInput(ctx.body);
      if (typeof parsed === "string") return badRequest(parsed);

      // 采纳"项目建议"时，若项目尚不存在则自动创建并关联
      if (parsed.projectId === null && typeof (ctx.body as Record<string, unknown>).projectName === "string") {
        const raw = ctx.body as Record<string, unknown>;
        const name = String(raw.projectName).trim();
        if (name) {
          const path = typeof raw.projectPath === "string" ? raw.projectPath : null;
          const project = ensureProject(ctx.db, { name, path });
          parsed.projectId = project.id;
        }
      }

      const claim = repo.upsertClaim(ctx.db, parsed);
      return { status: 201, body: { claim } };
    },
  },

  {
    // 关联/解除端口与项目：只改归属，不动用途。
    // 端口尚未登记时，用 body.purpose（前端默认传项目名）建立一条登记。
    method: "POST",
    path: "/api/ports/associate",
    handler: (ctx) => {
      const raw = (typeof ctx.body === "object" && ctx.body !== null ? ctx.body : {}) as Record<
        string,
        unknown
      >;

      const port = typeof raw.port === "number" ? Math.trunc(raw.port) : NaN;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return badRequest("port 必须是 1..65535 的整数");
      }
      const protocol = String(raw.protocol ?? "").toLowerCase();
      if (!PROTOCOLS.includes(protocol as PortProtocol)) return badRequest("protocol 必须是 tcp / udp / both");

      let projectId: number | null = null;
      if (raw.projectId !== null && raw.projectId !== undefined) {
        if (typeof raw.projectId !== "number" || !Number.isInteger(raw.projectId) || raw.projectId <= 0) {
          return badRequest("projectId 必须是正整数或 null");
        }
        if (!getProject(ctx.db, raw.projectId)) return badRequest("项目不存在");
        projectId = raw.projectId;
      }

      const existing = repo.getClaim(ctx.db, protocol, port);
      if (existing) {
        // 保留原有用途，只改归属（实现用 upsert：回填现有字段）。
        const claim = repo.upsertClaim(ctx.db, {
          port: existing.port,
          protocol: existing.protocol as PortProtocol,
          purpose: existing.purpose,
          description: existing.description,
          unit: existing.unit,
          source: existing.source,
          projectId,
        });
        return { body: { claim } };
      }

      const purpose = String(raw.purpose ?? "").trim();
      if (!purpose) return badRequest("端口尚未登记：请先登记用途，或在请求中提供 purpose");
      const claim = repo.upsertClaim(ctx.db, {
        port,
        protocol: protocol as PortProtocol,
        purpose,
        source: "suggested",
        projectId,
      });
      return { status: 201, body: { claim } };
    },
  },

  {
    method: "DELETE",
    path: "/api/ports/claim/:protocol/:port",
    handler: (ctx) => {
      const protocol = ctx.params.protocol ?? "";
      const port = Number(ctx.params.port);
      if (!PROTOCOLS.includes(protocol as PortProtocol) || !Number.isInteger(port)) {
        return badRequest("协议或端口不合法");
      }
      const deleted = repo.deleteClaim(ctx.db, protocol, port);
      return { body: { deleted } };
    },
  },
];
