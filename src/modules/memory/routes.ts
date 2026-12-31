import type { Route } from "../../core/types.ts";
import * as model from "./model.ts";

/** memory 模块路由。命名空间：/api/memory/ */

export const memoryRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/memory/facts",
    handler: async (ctx) => {
      const top = Number(ctx.url.searchParams.get("top") ?? 15);
      const facts = await model.readMemoryFacts(Number.isFinite(top) ? Math.min(50, Math.max(1, top)) : 15);
      return { body: facts };
    },
  },
  {
    method: "GET",
    path: "/api/memory/history",
    handler: (ctx) => {
      const params = ctx.url.searchParams;
      const hours = Number(params.get("hours") ?? 24);
      const maxPoints = Number(params.get("maxPoints") ?? 240);
      const history = model.memoryHistory(ctx.db, {
        hours: Number.isFinite(hours) ? hours : 24,
        maxPoints: Number.isFinite(maxPoints) ? maxPoints : 240,
      });
      return { body: history };
    },
  },
];
