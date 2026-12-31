import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { packageRoutes } from "./routes.ts";

/**
 * packages 模块：包查询与更新（Arch 走 pacman，Ubuntu / Debian 走 apt）。
 *
 * 这是 sysmgr 的第一个模块，也是模块接口的参考实现：
 * - `routes`：该模块的 Controller 路由；
 * - `summary`：向首页概览贡献卡片；
 * - `actions`：声明需要特权的写操作，供 Phase 2 特权执行器白名单派发。
 */
export const packagesModule: Module = {
  id: "packages",
  title: "包管理",
  description: "系统包查询与更新（pacman / apt）",
  routes: packageRoutes,
  async summary() {
    const isApt = model.backend() === "apt";
    const [installed, orphans, foreign, cache] = await Promise.all([
      model.listInstalled(),
      model.listOrphans(),
      model.listForeign(),
      model.cacheSize(),
    ]);
    return [
      { label: "已安装包", value: installed.length },
      {
        label: "孤儿包",
        value: orphans.length,
        hint: isApt ? "apt-get -s autoremove" : "pacman -Qdtq",
      },
      {
        label: "外部包",
        value: foreign.length,
        hint: isApt ? "本地安装（不在仓库）" : "通常来自 AUR",
      },
      { label: isApt ? "apt 缓存" : "pacman 缓存", value: cache.human },
    ];
  },
  actions: [
    { id: "packages.install", requiresRoot: true, description: "安装包" },
    { id: "packages.remove", requiresRoot: true, description: "卸载包" },
    { id: "packages.upgrade", requiresRoot: true, description: "升级包或全量升级" },
    { id: "packages.clean-cache", requiresRoot: true, description: "清理包管理器下载缓存" },
  ],
};
