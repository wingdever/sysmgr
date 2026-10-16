import type { Route } from "../../core/types.ts";
import * as graph from "./graph.ts";
import * as model from "./model.ts";

/** 解析查询参数中的整数并夹在 [min, max] 内。 */
function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const value = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * packages 模块的 Controller 路由。
 * 路径统一以 /api/packages/ 为命名空间。
 * 注意：用具名子路径（info/:name）而非直接把 :name 挂在模块根，
 * 以免与 installed/updates 等固定路径冲突。
 */
export const packageRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/packages/installed",
    handler: async (ctx) => {
      const query = (ctx.url.searchParams.get("q") ?? "").trim().toLowerCase();
      const all = await model.listInstalled();
      const items = query
        ? all.filter((pkg) => pkg.name.toLowerCase().includes(query))
        : all;
      return { body: { total: items.length, items } };
    },
  },
  {
    method: "GET",
    path: "/api/packages/search",
    handler: async (ctx) => {
      const query = ctx.url.searchParams.get("q") ?? "";
      return { body: { query, items: await model.search(query) } };
    },
  },
  {
    method: "GET",
    path: "/api/packages/updates",
    handler: async () => ({ body: await model.checkUpdates() }),
  },
  {
    method: "GET",
    path: "/api/packages/orphans",
    handler: async () => ({ body: { orphans: await model.listOrphans() } }),
  },
  {
    method: "GET",
    path: "/api/packages/foreign",
    handler: async () => ({ body: { foreign: await model.listForeign() } }),
  },
  {
    method: "GET",
    path: "/api/packages/cache",
    handler: async () => ({ body: await model.cacheSize() }),
  },
  {
    method: "GET",
    path: "/api/packages/graph",
    handler: async (ctx) => {
      const name = (ctx.url.searchParams.get("name") ?? "").trim();
      if (!name) return { status: 400, body: { error: "缺少 name 参数" } };
      const params = ctx.url.searchParams;
      const rawDirection = params.get("direction");
      const truthy = (value: string | null) => value === "1" || value === "true";
      const index = await graph.loadIndex();
      const subgraph = graph.buildSubgraph(index, {
        root: name,
        depth: clampInt(params.get("depth"), 1, 1, 3),
        direction: rawDirection === "deps" || rawDirection === "rdeps" ? rawDirection : "both",
        excludeRoot: truthy(params.get("excludeRoot")),
        minDegree: clampInt(params.get("minDegree"), 0, 0, 100),
        limit: clampInt(params.get("limit"), graph.NEIGHBORHOOD_LIMIT, 1, graph.NEIGHBORHOOD_LIMIT_MAX),
      });
      if (!subgraph) {
        return { status: 404, body: { error: `未安装的包：${name}` } };
      }
      return { body: subgraph };
    },
  },
  {
    method: "GET",
    path: "/api/packages/graph/overview",
    handler: async (ctx) => {
      const limit = clampInt(ctx.url.searchParams.get("limit"), 60, 10, 200);
      const index = await graph.loadIndex();
      return { body: graph.graphOverview(index, limit) };
    },
  },
  {
    method: "GET",
    path: "/api/packages/info/:name",
    handler: async (ctx) => {
      const info = await model.info(ctx.params.name ?? "");
      if (!info) return { status: 404, body: { error: "package not found" } };
      return { body: info };
    },
  },
];
