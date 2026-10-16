import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 持久化层（SQLite / node:sqlite，零依赖）。
 *
 * 原则（见 docs/database.md）：
 * - 只持久化 **sysmgr 自己的领域数据**（用户意图、注解、关系、历史、设置），
 *   系统状态（已装包、监听端口…）一律实时查询，不镜像入库。
 * - 迁移是**纯 SQL、只增不改**，用 `PRAGMA user_version` 追踪版本。
 */

export type { DatabaseSync };

/** 打开数据库并设置连接级 PRAGMA（必须在事务之外执行）。 */
export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA synchronous = NORMAL");
  return db;
}

/** 当前 schema 版本。 */
export function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  return row?.user_version ?? 0;
}

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export interface MigrationResult {
  from: number;
  to: number;
  /** 本次实际应用的迁移文件名（幂等执行时为空）。 */
  applied: string[];
}

/** 迁移文件名约定：NNN_描述.sql（如 001_init.sql）。 */
const MIGRATION_RE = /^(\d+)_[a-z0-9_]+\.sql$/i;

/** 读取并按版本号升序排列迁移文件。 */
export function loadMigrations(dir: string): Migration[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  return files
    .filter((file) => MIGRATION_RE.test(file))
    .map((file) => {
      const version = Number((MIGRATION_RE.exec(file) as RegExpExecArray)[1]);
      return { version, name: file, sql: readFileSync(join(dir, file), "utf8") };
    })
    .sort((a, b) => a.version - b.version);
}

/**
 * 应用所有版本号大于当前 `user_version` 的迁移。
 * 每个迁移在**单个事务**内执行：失败则整体回滚且不推进版本。
 */
export function migrate(db: DatabaseSync, dir: string): MigrationResult {
  const from = userVersion(db);
  let to = from;
  const applied: string[] = [];

  for (const migration of loadMigrations(dir)) {
    if (migration.version <= to) continue;
    db.exec("BEGIN");
    try {
      db.exec(migration.sql);
      // user_version 不支持参数绑定；版本号来自文件名正则，仅数字。
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`迁移 ${migration.name} 失败: ${message}`);
    }
    to = migration.version;
    applied.push(migration.name);
  }

  return { from, to, applied };
}

/** 列出用户表（排除 SQLite 内部表）。 */
export function listTables(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}
