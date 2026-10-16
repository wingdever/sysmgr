import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { portRoutes } from "./routes.ts";

/**
 * ports 模块：本机监听端口与占用进程。
 *
 * 解决的痛点：项目多、随手起的服务占着各种端口，容易混乱。
 * 本模块把"哪个端口 → 哪个进程 → 属于哪个项目(工作目录)"呈现出来，
 * 并高亮**对外暴露**的绑定。
 *
 * 权限：只读，非 root。可看到本人进程的 PID/工作目录；
 * 其他用户（如 root）属主的监听仅显示端口，进程信息留白（Phase 2 可由特权执行器补全）。
 */
export const portsModule: Module = {
  id: "ports",
  title: "端口",
  description: "本机监听端口与占用进程",
  routes: portRoutes,
  async summary() {
    const stats = await model.portStats();
    return [
      { label: "监听端口", value: stats.total },
      { label: "对外暴露", value: stats.exposed, hint: "非仅回环" },
      { label: "占用进程", value: stats.processes },
    ];
  },
  actions: [
    // 结束"本人"进程无需 root；故 requiresRoot 为 false。
    {
      id: "ports.kill",
      requiresRoot: false,
      description: "结束占用端口的进程（仅限本人进程）",
    },
  ],
};
