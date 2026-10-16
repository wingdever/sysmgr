import type { DatabaseSync } from "node:sqlite";
import type { Project, ProjectInput } from "./types.ts";

// ---------------------------------------------------------------------------
// 项目仓储（Model 层的持久化部分）。
//
// 项目是本系统的"领域实体"，归 projects 模块所有。
// ports 模块单向依赖本模块（读取项目用于推断、写入项目用于自动登记），
// 因此这里不能反向 import ports（否则成环）。
// ---------------------------------------------------------------------------

interface ProjectRow {
  id: number;
  name: string;
  description: string;
  path: string | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, name, description, path, created_at, updated_at";

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    path: row.path,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 全部项目，按名称排序。 */
export function listProjects(db: DatabaseSync): Project[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM project ORDER BY name`)
    .all() as unknown as ProjectRow[];
  return rows.map(toProject);
}

export function getProject(db: DatabaseSync, id: number): Project | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM project WHERE id = ?`)
    .get(id) as ProjectRow | undefined;
  return row ? toProject(row) : null;
}

export function findProjectByName(db: DatabaseSync, name: string): Project | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM project WHERE name = ?`)
    .get(name) as ProjectRow | undefined;
  return row ? toProject(row) : null;
}

/** 新建项目。名称重复时抛出（由路由层转成 409）。 */
export function createProject(db: DatabaseSync, input: ProjectInput): Project {
  const name = input.name.trim();
  if (findProjectByName(db, name)) {
    throw new Error(`项目「${name}」已存在`);
  }
  const now = Date.now();
  db.prepare(
    "INSERT INTO project (name, description, path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  ).run(name, input.description ?? "", input.path ?? null, now, now);
  const created = findProjectByName(db, name);
  if (!created) throw new Error("项目创建失败");
  return created;
}

/** 更新项目；不存在时返回 null。改名为已占用的名称时抛出。 */
export function updateProject(
  db: DatabaseSync,
  id: number,
  input: Partial<ProjectInput>,
): Project | null {
  const current = getProject(db, id);
  if (!current) return null;

  const name = input.name !== undefined ? input.name.trim() : current.name;
  if (!name) throw new Error("项目名称不能为空");
  const clash = findProjectByName(db, name);
  if (clash && clash.id !== id) throw new Error(`项目「${name}」已存在`);

  const description = input.description !== undefined ? input.description : current.description;
  const path = input.path !== undefined ? input.path : current.path;

  db.prepare(
    "UPDATE project SET name = ?, description = ?, path = ?, updated_at = ? WHERE id = ?",
  ).run(name, description, path, Date.now(), id);
  return getProject(db, id);
}

/** 删除项目。port_claim.project_id 为 ON DELETE SET NULL，端口的登记会保留但解除归属。 */
export function deleteProject(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM project WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

/** 按名称找到项目，没有则创建（供 ports 模块"采纳项目建议"时自动登记）。 */
export function ensureProject(
  db: DatabaseSync,
  input: { name: string; path?: string | null; description?: string },
): Project {
  const name = input.name.trim();
  const existing = findProjectByName(db, name);
  if (existing) return existing;

  const now = Date.now();
  db.prepare(
    "INSERT INTO project (name, description, path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  ).run(name, input.description ?? "", input.path ?? null, now, now);

  const created = findProjectByName(db, name);
  if (!created) throw new Error("项目创建失败");
  return created;
}
