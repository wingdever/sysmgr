import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { processesRoutes } from "./routes.ts";

/**
 * processes 模块：**本机进程**——谁在跑、吃多少 CPU / 内存、谁起了谁。
 *
 * 回答三个问题：
 * 1. 这台机器上**现在有哪些进程**、各自什么状态？
 * 2. 哪些**吃 CPU / 内存**最多？（生命周期平均，同 `ps`）
 * 3. 某个进程的**命令行 / 工作目录 / 父子关系 / 监听端口**是什么？
 *
 * 数据源是 `/proc`（+ `/etc/passwd`），全部实时读、**不落库、无表、无写操作**——
 * 进程短命（每次刷新就是另一批 pid），没有任何"用户知识"需要存。
 *
 * ⚠️ **只读观察**：不结束、不暂停、不发信号。进程控制是写操作，本模块不做。
 * 详见 docs/processes.md。
 */
export const processesModule: Module = {
  id: "processes",
  title: "进程",
  description: "本机进程：谁在跑、吃多少 CPU/内存、父子关系（只读观察）",
  routes: processesRoutes,
  summary: () => model.summaryItems(),
};
