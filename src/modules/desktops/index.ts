import type { Module } from "../../core/types.ts";
import { desktopRoutes } from "./routes.ts";

/**
 * desktops 模块：.desktop 文件的**原样观察**。
 *
 * 与 apps 互补——apps 只列"进菜单的应用"，会丢弃 NoDisplay / 非 Application /
 * 缺字段的条目；本模块把它们**全部**列出，并解释"为什么没进应用"，
 * 还支持查看原始文件内容。全部实时读取，**不落库、无表**。
 * 详见 docs/desktops.md。
 */
export const desktopsModule: Module = {
  id: "desktops",
  title: "desktop 文件",
  description: ".desktop 启动项清单：全部条目 + 为何未进应用",
  routes: desktopRoutes,
};
