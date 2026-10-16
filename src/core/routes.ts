import { config } from "./config.ts";
import { listTables, userVersion } from "./db.ts";
import type { AppContext } from "./context.ts";
import { FsError, listDirectories } from "./fs.ts";
import { hostStats } from "./host.ts";
import type { Route } from "./types.ts";

/**
 * core 级路由：健康检查、模块清单、主机概览、聚合概览、数据库状态。
 * 这些与任何具体子系统无关，因此属于核心层而非模块。
 */
export function coreRoutes(ctx: AppContext): Route[] {
  return [
    {
      method: "GET",
      path: "/api/health",
      handler: () => ({ body: { ok: true, service: config.app } }),
    },
    {
      method: "GET",
      path: "/api/modules",
      handler: () => ({
        body: {
          modules: ctx.registry.list(),
          actions: ctx.registry.actions(),
        },
      }),
    },
    {
      method: "GET",
      path: "/api/host",
      handler: () => ({ body: hostStats() }),
    },
    {
      method: "GET",
      path: "/api/overview",
      handler: async () => ({
        body: { host: hostStats(), modules: await ctx.registry.overview(ctx.db) },
      }),
    },
    {
      // 只读目录浏览：给"选择路径"类界面用（如 projects 的导入项目）。
      method: "GET",
      path: "/api/fs/dirs",
      handler: async (ctx) => {
        try {
          const listing = await listDirectories(ctx.url.searchParams.get("path"), {
            showHidden: ctx.url.searchParams.get("hidden") === "1",
          });
          return { body: listing };
        } catch (error) {
          const code = error instanceof FsError ? error.code : "";
          const status = code === "EACCES" || code === "EPERM" ? 403 : 400;
          return { status, body: { error: (error as Error).message } };
        }
      },
    },
    {
      method: "GET",
      path: "/api/db",
      handler: () => ({
        body: {
          path: config.dbPath,
          schemaVersion: userVersion(ctx.db),
          tables: listTables(ctx.db),
        },
      }),
    },
  ];
}
