import type { DatabaseSync } from "node:sqlite";
import type { Registry } from "./registry.ts";

/** 应用级上下文：core 与各模块共用（注册表 + 数据库连接）。 */
export interface AppContext {
  registry: Registry;
  db: DatabaseSync;
}
