import { createReadStream } from "node:fs";
import { config } from "../../core/config.ts";
import type { Route } from "../../core/types.ts";
import * as captures from "./captures.ts";
import { readCapturePolicy } from "./capture-policy.ts";
import * as model from "./model.ts";
import * as store from "./store.ts";
import { ALLOW_KINDS, type AllowInput, type AllowKind } from "./types.ts";

/** network 模块的 Controller 路由。命名空间：/api/network/ */

function badRequest(message: string) {
  return { status: 400, body: { error: message } } as const;
}

function parseAllowInput(body: unknown): AllowInput | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "请求体必须是 JSON 对象";
  }
  const raw = body as Record<string, unknown>;
  const kind = String(raw.kind ?? "").trim() as AllowKind;
  if (!ALLOW_KINDS.includes(kind)) {
    return `kind 必须是 ${ALLOW_KINDS.join(" / ")} 之一`;
  }
  const target = String(raw.target ?? "").trim();
  if (!target) return "target 不能为空";
  if (target.length > 200) return "target 过长（≤200 字符）";
  if (kind === "listener") {
    const match = /^(tcp|udp)\/(\d{1,5})$/.exec(target);
    if (!match) return "listener 的 target 必须是 tcp/<端口> 或 udp/<端口>";
    const port = Number(match[2]);
    if (port < 1 || port > 65535) return "端口必须在 1..65535";
  } else if (!/^[a-z0-9_.:/-]+$/i.test(target)) {
    return "target 含非法字符";
  }
  const purpose = typeof raw.purpose === "string" ? raw.purpose.trim().slice(0, 500) : "";
  return { kind, target, purpose };
}

export const networkRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/network/listeners",
    handler: async (ctx) => {
      const { entries, exposed, unlisted } = await model.listListeners(ctx.db);
      return { body: { total: entries.length, exposed, unlisted, entries } };
    },
  },
  {
    // 流量历史：按窗口聚合 + 疑似尖峰
    method: "GET",
    path: "/api/network/traffic/history",
    handler: (ctx) => {
      const params = ctx.url.searchParams;
      const hours = Number(params.get("hours") ?? 24);
      const maxPoints = Number(params.get("maxPoints") ?? 240);
      const history = model.trafficHistory(ctx.db, {
        interface: params.get("interface") ?? undefined,
        hours: Number.isFinite(hours) ? hours : 24,
        maxPoints: Number.isFinite(maxPoints) ? maxPoints : 240,
      });
      return { body: history };
    },
  },
  {
    // 当前抓包策略（硬护栏）；修改策略走 network.setCapturePolicy 提议
    method: "GET",
    path: "/api/network/capture-policy",
    handler: () => ({ body: { policy: readCapturePolicy(config.captureDir) } }),
  },
  {
    // 抓包记录（文件在 captureDir，由助手按策略内规则启动/停止）
    method: "GET",
    path: "/api/network/captures",
    handler: () => ({ body: { items: captures.listCaptures() } }),
  },
  {
    method: "GET",
    path: "/api/network/captures/:id",
    handler: (ctx) => {
      const id = String(ctx.params.id ?? "");
      const item = captures.listCaptures().find((entry) => entry.id === id);
      if (!item) return { status: 404, body: { error: "抓包记录不存在" } };
      return { body: item };
    },
  },
  {
    method: "GET",
    path: "/api/network/captures/:id/download",
    handler: async (ctx) => {
      const id = String(ctx.params.id ?? "");
      const file = captures.captureFile(id);
      if (!file) return { status: 404, body: { error: "抓包文件不存在" } };
      const stream = createReadStream(file);
      ctx.res.writeHead(200, {
        "content-type": "application/vnd.tcpdump.pcap",
        "content-disposition": `attachment; filename="${id}.pcap"`,
        "cache-control": "no-store",
      });
      await new Promise<void>((resolve, reject) => {
        stream.on("error", reject);
        ctx.res.on("finish", resolve);
        ctx.res.on("close", resolve);
        stream.pipe(ctx.res);
      });
      return { body: null };
    },
  },
  {
    method: "DELETE",
    path: "/api/network/captures/:id",
    handler: (ctx) => {
      const id = String(ctx.params.id ?? "");
      const result = captures.deleteCapture(id);
      if (!result.ok) return { status: 400, body: { error: result.error } };
      return { body: { ok: true } };
    },
  },
  {
    method: "GET",
    path: "/api/network/firewall",
    handler: async () => ({ body: await model.firewallFacts() }),
  },
  {
    // 实时网络流量：接口速率（两次采样差分）+ 连接字节（TCP）
    method: "GET",
    path: "/api/network/traffic",
    handler: async () => ({ body: await model.trafficFacts() }),
  },
  {
    method: "GET",
    path: "/api/network/nginx",
    handler: async () => ({ body: await model.nginxFacts() }),
  },
  {
    method: "GET",
    path: "/api/network/allowlist",
    handler: (ctx) => {
      const raw = (ctx.url.searchParams.get("kind") ?? "").trim();
      if (raw && !ALLOW_KINDS.includes(raw as AllowKind)) {
        return badRequest(`kind 必须是 ${ALLOW_KINDS.join(" / ")} 之一`);
      }
      const items = store.listAllow(ctx.db, raw ? (raw as AllowKind) : undefined);
      return { body: { total: items.length, items } };
    },
  },
  {
    method: "POST",
    path: "/api/network/allowlist",
    handler: (ctx) => {
      const parsed = parseAllowInput(ctx.body);
      if (typeof parsed === "string") return badRequest(parsed);
      return { body: store.upsertAllow(ctx.db, parsed) };
    },
  },
  {
    method: "DELETE",
    path: "/api/network/allowlist/:id",
    handler: (ctx) => {
      const id = Number(ctx.params.id);
      if (!Number.isInteger(id) || id <= 0) return badRequest("id 必须是正整数");
      if (!store.deleteAllow(ctx.db, id)) {
        return { status: 404, body: { error: "登记不存在" } };
      }
      return { body: { ok: true } };
    },
  },
];
