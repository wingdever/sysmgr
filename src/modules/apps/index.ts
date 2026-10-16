import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { appRoutes } from "./routes.ts";

/**
 * apps 模块：把"有界面的软件"聚合出来。
 *
 * 定义：应用 = **主体**（pacman 包 / 本地目录 / sysmgr 项目）× **界面面**
 * （.desktop 启动项 / 监听端口）。因此**不建 app 表**——应用是实时 join 的视图。
 *
 * 证据（desktop、包归属、进程 exe、监听端口）全部实时查、不落库；
 * 系统状态与用户知识的分工见 docs/apps.md。
 */
export const appsModule: Module = {
  id: "apps",
  title: "应用",
  description: "有界面的软件：desktop 启动项 + 带端口的项目",
  routes: appRoutes,
  async summary() {
    const stats = await model.desktopStats();
    return [
      { label: "桌面应用", value: stats.apps, hint: "有 .desktop 启动项" },
      { label: "无主应用", value: stats.unmanaged, hint: "无 pacman 包" },
    ];
  },
};
