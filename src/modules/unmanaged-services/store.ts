import type { DatabaseSync } from "node:sqlite";
import type { ServiceRecord } from "./types.ts";

// ---------------------------------------------------------------------------
// unmanaged-services 挂靠仓储（Model 层的持久化部分）。
//
// 只存**推不出来的用户知识**：用途备注、**启动方式**（自动探测不到时）、归属项目。
// 候选清单本身（路径 / 入口 / 运行态 / 端口 / 配置 / 清单）全部实时推导，不入库
// （见 docs/unmanaged-services.md）。
//
// **自动保持稀疏**：三列（note / start_hint / project_id）全空时把行删掉——
// "撤销记录"因此不需要单独的删除语义，行消失即回到"未记录"。
// 与 `unmanaged` / `desktop` / `port_claim` 同一模式。
// ---------------------------------------------------------------------------

interface RecordRow {
  id: number;
  path: string;
  note: string;
  start_hint: string;
  project_id: number | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, path, note, start_hint, project_id, created_at, updated_at";

function toRecord(row: RecordRow): ServiceRecord {
  return {
    id: row.id,
    path: row.path,
    note: row.note,
    startHint: row.start_hint,
    projectId: row.project_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getRow(db: DatabaseSync, path: string): RecordRow | undefined {
  return db.prepare(`SELECT ${COLUMNS} FROM unmanaged_service WHERE path = ?`).get(path) as
    | RecordRow
    | undefined;
}

export function listRecords(db: DatabaseSync): ServiceRecord[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM unmanaged_service ORDER BY path`)
    .all() as unknown as RecordRow[];
  return rows.map(toRecord);
}

/** path → 记录（供组装清单时现查用户知识）。 */
export function recordMap(db: DatabaseSync): Map<string, ServiceRecord> {
  const map = new Map<string, ServiceRecord>();
  for (const record of listRecords(db)) map.set(record.path, record);
  return map;
}

export function getRecord(db: DatabaseSync, path: string): ServiceRecord | null {
  const row = getRow(db, path);
  return row ? toRecord(row) : null;
}

export interface RecordPatch {
  note?: string;
  startHint?: string;
  /** `null` = 解除归属；省略 = 不改。 */
  projectId?: number | null;
}

/**
 * 写入/更新一条记录（自然键 path，幂等）。
 *
 * 应用 patch 后若三列全空，则**删行**并返回 null —— 即"回到未记录"。
 */
export function upsertRecord(
  db: DatabaseSync,
  path: string,
  patch: RecordPatch,
): ServiceRecord | null {
  const current = getRecord(db, path);
  const note = patch.note !== undefined ? patch.note : (current?.note ?? "");
  const startHint = patch.startHint !== undefined ? patch.startHint : (current?.startHint ?? "");
  const projectId = patch.projectId !== undefined ? patch.projectId : (current?.projectId ?? null);

  if (!note.trim() && !startHint.trim() && projectId === null) {
    if (current) deleteRecord(db, path);
    return null;
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO unmanaged_service (path, note, start_hint, project_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       note = excluded.note,
       start_hint = excluded.start_hint,
       project_id = excluded.project_id,
       updated_at = excluded.updated_at`,
  ).run(path, note, startHint, projectId, current?.createdAt ?? now, now);

  const row = getRow(db, path);
  if (!row) throw new Error("unmanaged_service 记录写入失败");
  return toRecord(row);
}

export function deleteRecord(db: DatabaseSync, path: string): boolean {
  return Number(db.prepare("DELETE FROM unmanaged_service WHERE path = ?").run(path).changes) > 0;
}
