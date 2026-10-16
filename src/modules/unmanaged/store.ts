import type { DatabaseSync } from "node:sqlite";
import type { UnmanagedRecord, Verdict } from "./types.ts";

// ---------------------------------------------------------------------------
// unmanaged 挂靠仓储（Model 层的持久化部分）。
//
// 只存**推不出来的用户知识**：这个软件"保留"还是"待清理"、备注、归属项目。
// 候选清单本身（路径 / 版本 / 可执行 / 关联）全部实时推导，不入库（见 docs/unmanaged.md）。
//
// **自动保持稀疏**：三项（verdict / note / projectId）全空时把行删掉——
// "撤销确认"因此不需要单独的删除语义，行消失即回到未确认。
// ---------------------------------------------------------------------------

interface RecordRow {
  id: number;
  path: string;
  verdict: string | null;
  note: string;
  project_id: number | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, path, verdict, note, project_id, created_at, updated_at";

function toRecord(row: RecordRow): UnmanagedRecord {
  return {
    id: row.id,
    path: row.path,
    verdict: row.verdict === "keep" || row.verdict === "cleanup" ? row.verdict : null,
    note: row.note,
    projectId: row.project_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getRow(db: DatabaseSync, path: string): RecordRow | undefined {
  return db.prepare(`SELECT ${COLUMNS} FROM unmanaged WHERE path = ?`).get(path) as
    | RecordRow
    | undefined;
}

export function listRecords(db: DatabaseSync): UnmanagedRecord[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM unmanaged ORDER BY path`)
    .all() as unknown as RecordRow[];
  return rows.map(toRecord);
}

/** path → 记录（供组装清单时现查结论）。 */
export function recordMap(db: DatabaseSync): Map<string, UnmanagedRecord> {
  const map = new Map<string, UnmanagedRecord>();
  for (const record of listRecords(db)) map.set(record.path, record);
  return map;
}

export function getRecord(db: DatabaseSync, path: string): UnmanagedRecord | null {
  const row = getRow(db, path);
  return row ? toRecord(row) : null;
}

export interface RecordPatch {
  /** `null` = 撤销结论；省略 = 不改。 */
  verdict?: Verdict | null;
  note?: string;
  /** `null` = 解除归属；省略 = 不改。 */
  projectId?: number | null;
}

/**
 * 写入/更新一条记录（自然键 path，幂等）。
 *
 * 应用 patch 后若三项全空，则**删行**并返回 null —— 即"回到未确认"。
 */
export function upsertRecord(
  db: DatabaseSync,
  path: string,
  patch: RecordPatch,
): UnmanagedRecord | null {
  const current = getRecord(db, path);
  const verdict = patch.verdict !== undefined ? patch.verdict : (current?.verdict ?? null);
  const note = patch.note !== undefined ? patch.note : (current?.note ?? "");
  const projectId = patch.projectId !== undefined ? patch.projectId : (current?.projectId ?? null);

  if (verdict === null && !note.trim() && projectId === null) {
    if (current) deleteRecord(db, path);
    return null;
  }

  const now = Date.now();
  db.prepare(
    `INSERT INTO unmanaged (path, verdict, note, project_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       verdict = excluded.verdict,
       note = excluded.note,
       project_id = excluded.project_id,
       updated_at = excluded.updated_at`,
  ).run(path, verdict, note, projectId, current?.createdAt ?? now, now);

  const row = getRow(db, path);
  if (!row) throw new Error("unmanaged 记录写入失败");
  return toRecord(row);
}

export function deleteRecord(db: DatabaseSync, path: string): boolean {
  return Number(db.prepare("DELETE FROM unmanaged WHERE path = ?").run(path).changes) > 0;
}
