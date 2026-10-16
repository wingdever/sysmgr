import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { storageRoutes } from "./routes.ts";

/**
 * storage 模块：磁盘 / 分区 / 挂载 / 目录占用。
 *
 * 回答三个问题：
 * 1. 这台机器上有哪些块设备与分区、**哪些没被挂载**？（`lsblk`）
 * 2. 每个挂载点用了多少、还剩多少？（`findmnt`，使用率按 `df` 口径算）
 * 3. 某个目录里**谁在吃盘**？（`du`，**按需**触发，只统计一层）
 *
 * 全部实时查询、**不落库、无表、无写操作** —— 它没有任何"用户知识"要存。
 * 详见 docs/storage.md。
 */
export const storageModule: Module = {
  id: "storage",
  title: "磁盘与存储",
  description: "块设备 / 分区 / 挂载点 / 目录占用（含未挂载的分区）",
  routes: storageRoutes,
  summary: () => model.summaryItems(),
};
