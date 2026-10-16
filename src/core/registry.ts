import type { DatabaseSync } from "node:sqlite";
import type { Module, Route, SummaryItem } from "./types.ts";

/** 模块注册表：聚合所有模块的路由、概览贡献与动作声明。 */
export interface Registry {
  readonly modules: readonly Module[];
  /** 全部模块提供的路由（供服务器装配）。 */
  readonly routes: readonly Route[];
  /** 模块清单（供 /api/modules 与前端导航使用）。 */
  list(): Array<{ id: string; title: string; description?: string }>;
  /**
   * 聚合各模块的首页概览贡献；单个模块失败不影响整体。
   *
   * `db` 会传给每个模块的 `summary()`——因为概览里的数字常常要结合
   * **用户知识**（已登记的项目、已确认的结论…）才算得准，那些只在库里。
   */
  overview(db: DatabaseSync): Promise<SummaryItem[]>;
  /** 全部模块声明的特权动作（Phase 2 特权执行器使用）。 */
  actions(): Array<{ module: string; id: string; requiresRoot: boolean; description: string }>;
}

export function createRegistry(modules: readonly Module[]): Registry {
  const routes: Route[] = modules.flatMap((mod) => [...mod.routes]);

  return {
    modules,
    routes,
    list() {
      return modules.map((mod) => ({
        id: mod.id,
        title: mod.title,
        description: mod.description,
      }));
    },
    async overview(db) {
      const items: SummaryItem[] = [];
      const results = await Promise.allSettled(
        modules.filter((mod) => mod.summary).map((mod) => mod.summary?.(db)),
      );
      for (const result of results) {
        if (result.status === "fulfilled" && result.value) items.push(...result.value);
      }
      return items;
    },
    actions() {
      return modules.flatMap((mod) =>
        (mod.actions ?? []).map((action) => ({ module: mod.id, ...action })),
      );
    },
  };
}
