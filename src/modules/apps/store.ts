import type { DatabaseSync } from "node:sqlite";

// ---------------------------------------------------------------------------
// desktop 挂靠仓储（Model 层的持久化部分）。
//
// 只存**推不出来的知识**：某个 .desktop 文件 → 某个 sysmgr 项目。
// desktop 的 Name/Exec/Icon/包归属全部实时推导，不入库（见 docs/apps.md §8）。
// ---------------------------------------------------------------------------

export interface DesktopAssignment {
  id: number;
  path: string;
  projectId: number | null;
  createdAt: number;
  updatedAt: number;
}

interface AssignmentRow {
  id: number;
  path: string;
  project_id: number | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, path, project_id, created_at, updated_at";

function toAssignment(row: AssignmentRow): DesktopAssignment {
  return {
    id: row.id,
    path: row.path,
    projectId: row.project_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 全部挂靠行（含 project_id 为空的"孤儿"行）。 */
export function listAssignments(db: DatabaseSync): DesktopAssignment[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM desktop ORDER BY path`)
    .all() as unknown as AssignmentRow[];
  return rows.map(toAssignment);
}

/**
 * path → projectId 表（只含**已指派到项目**的行），供 `buildApps` 现算归属。
 * 注意：`port_claim` 里的 purpose 类似——这里存的是结论，不是证据。
 */
export function assignmentMap(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare("SELECT path, project_id FROM desktop WHERE project_id IS NOT NULL")
    .all() as unknown as Array<{ path: string; project_id: number }>;
  return new Map(rows.map((row) => [row.path, row.project_id]));
}

/** 指派某个 desktop 到项目（自然键 path，幂等）。 */
export function upsertAssignment(
  db: DatabaseSync,
  path: string,
  projectId: number,
): DesktopAssignment {
  const now = Date.now();
  db.prepare(
    `INSERT INTO desktop (path, project_id, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       project_id = excluded.project_id,
       updated_at = excluded.updated_at`,
  ).run(path, projectId, now, now);

  const row = db
    .prepare(`SELECT ${COLUMNS} FROM desktop WHERE path = ?`)
    .get(path) as AssignmentRow | undefined;
  if (!row) throw new Error("desktop 指派写入失败");
  return toAssignment(row);
}

/** 解除若干 desktop 的指派（直接删行）。返回删除的行数。 */
export function deleteAssignments(db: DatabaseSync, paths: readonly string[]): number {
  const stmt = db.prepare("DELETE FROM desktop WHERE path = ?");
  let removed = 0;
  for (const path of paths) removed += Number(stmt.run(path).changes);
  return removed;
}
