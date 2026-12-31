import type { Route } from "../../core/types.ts";
import * as model from "./model.ts";

/** resources 模块路由。命名空间：/api/resources/ */

function numberParam(raw: string | null, fallback: number | undefined, min: number, max: number): number | undefined {
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export const resourcesRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/resources/heavy",
    handler: async (ctx) => {
      const params = ctx.url.searchParams;
      const memMb = numberParam(params.get("memMb"), undefined, 1, 1_000_000);
      const cpuPct = numberParam(params.get("cpuPct"), undefined, 0.1, 10_000);
      const snapshot = await model.collectResources({ memMb, cpuPct });
      return { body: snapshot };
    },
  },
  {
    method: "POST",
    path: "/api/resources/audits",
    handler: async (ctx) => {
      const body = ctx.body;
      const raw = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
      const note = typeof raw.note === "string" ? raw.note.trim() : "";
      const memMb = typeof raw.memMb === "number" && Number.isFinite(raw.memMb) ? raw.memMb : undefined;
      const cpuPct = typeof raw.cpuPct === "number" && Number.isFinite(raw.cpuPct) ? raw.cpuPct : undefined;
      const audit = await model.startAudit(ctx.db, note, { memMb, cpuPct });
      return { body: audit };
    },
  },
  {
    method: "GET",
    path: "/api/resources/audits",
    handler: (ctx) => {
      const limit = Number(ctx.url.searchParams.get("limit") ?? 50);
      return { body: { items: model.listAudits(ctx.db, Number.isFinite(limit) ? limit : 50) } };
    },
  },
  {
    method: "GET",
    path: "/api/resources/audits/:id",
    handler: (ctx) => {
      const id = Number(ctx.params.id);
      if (!Number.isInteger(id) || id <= 0) return { status: 400, body: { error: "id 必须是正整数" } };
      const audit = model.getAudit(ctx.db, id);
      if (!audit) return { status: 404, body: { error: "审计记录不存在" } };
      return { body: { audit, doc: model.readAuditDoc(audit) } };
    },
  },
];
