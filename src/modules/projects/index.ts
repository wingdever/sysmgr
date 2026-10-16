import type { Module } from "../../core/types.ts";
import { projectRoutes } from "./routes.ts";

/**
 * projects 模块：项目登记（名称 / 目录 / 说明），并把端口归属到项目。
 *
 * 定位：sysmgr 里"用户知识"的骨架。项目目录是 ports 模块把进程 cwd 归到项目的依据，
 * 而端口归属则落在 port_claim.project_id（由 ports 模块的接口写入）。
 *
 * 模块依赖：ports → projects（单向）。本模块不引用 ports，避免成环。
 */
export const projectsModule: Module = {
  id: "projects",
  title: "项目",
  description: "项目登记与端口归属",
  routes: projectRoutes,
};
