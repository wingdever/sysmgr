import type { Route } from "../../core/types.ts";
import * as model from "./model.ts";

/** filewatch 模块路由。命名空间：/api/filewatch/ */

function badRequest(message: string) {
  return { status: 400, body: { error: message } } as const;
}

export const filewatchRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/filewatch/roots",
    handler: (ctx) => {
      model.ensureRoots(ctx.db);
      return { body: { items: model.listRoots(ctx.db) } };
    },
  },
  {
    method: "POST",
    path: "/api/filewatch/roots",
    handler: (ctx) => {
      const body = ctx.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return badRequest("请求体必须是 JSON 对象");
      }
      const raw = body as Record<string, unknown>;
      const path = typeof raw.path === "string" ? raw.path : "";
      const note = typeof raw.note === "string" ? raw.note : "";
      const result = model.addRoot(ctx.db, path, note);
      if (typeof result === "string") return badRequest(result);
      return { body: result };
    },
  },
  {
    method: "DELETE",
    path: "/api/filewatch/roots/:id",
    handler: (ctx) => {
      const id = Number(ctx.params.id);
      if (!Number.isInteger(id) || id <= 0) return badRequest("id 必须是正整数");
      if (!model.deleteRoot(ctx.db, id)) return { status: 404, body: { error: "监控根目录不存在" } };
      return { body: { ok: true } };
    },
  },
  {
    method: "POST",
    path: "/api/filewatch/scan",
    handler: (ctx) => ({ body: { results: model.scanAll(ctx.db) } }),
  },
  {
    method: "GET",
    path: "/api/filewatch/changes",
    handler: (ctx) => {
      const params = ctx.url.searchParams;
      const hours = Number(params.get("hours") ?? 24);
      const limit = Number(params.get("limit") ?? 200);
      const rawRoot = params.get("rootId");
      const rootId = rawRoot ? Number(rawRoot) : undefined;
      if (rootId !== undefined && (!Number.isInteger(rootId) || rootId <= 0)) {
        return badRequest("rootId 必须是正整数");
      }
      const items = model.listChanges(ctx.db, {
        hours: Number.isFinite(hours) ? hours : 24,
        limit: Number.isFinite(limit) ? limit : 200,
        rootId,
      });
      return { body: { items } };
    },
  },
  {
    method: "GET",
    path: "/api/filewatch/status",
    handler: (ctx) => {
      model.ensureRoots(ctx.db);
      return { body: { items: model.scanStatus(ctx.db) } };
    },
  },
];
