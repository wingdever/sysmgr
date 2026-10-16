import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { packageRoutes } from "./routes.ts";

/**
 * packages 模块：pacman / AUR 的查询，以及（Phase 2 的）写操作声明。
 *
 * 这是 sysmgr 的第一个模块，也是模块接口的参考实现：
 * - `routes`：该模块的 Controller 路由；
 * - `summary`：向首页概览贡献卡片；
 * - `actions`：声明需要特权的写操作，供 Phase 2 特权执行器白名单派发。
 */
export const packagesModule: Module = {
  id: "packages",
  title: "包管理",
  description: "pacman / AUR 的包查询与更新",
  routes: packageRoutes,
  async summary() {
    const [installed, orphans, foreign, cache] = await Promise.all([
      model.listInstalled(),
      model.listOrphans(),
      model.listForeign(),
      model.cacheSize(),
    ]);
    return [
      { label: "已安装包", value: installed.length },
      { label: "孤儿包", value: orphans.length, hint: "pacman -Qdtq" },
      { label: "外部包", value: foreign.length, hint: "通常来自 AUR" },
      { label: "pacman 缓存", value: cache.human },
    ];
  },
  actions: [
    { id: "packages.install", requiresRoot: true, description: "安装包" },
    { id: "packages.remove", requiresRoot: true, description: "卸载包" },
    { id: "packages.upgrade", requiresRoot: true, description: "升级包或全量升级" },
    { id: "packages.clean-cache", requiresRoot: true, description: "清理 pacman 下载缓存" },
  ],
};
