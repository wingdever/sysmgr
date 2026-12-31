import type { DatabaseSync } from "node:sqlite";
import type { AllowEntry, AllowInput, AllowKind } from "./types.ts";

/**
 * 放行登记的仓储（exposure_allow 表）。
 * 只存用户知识：哪些暴露面是有意放行的；实时系统事实不入库。
 */

interface AllowRow {
  id: number;
  kind: string;
  target: string;
  purpose: string;
  created_at: number;
  updated_at: number;
}

function toEntry(row: AllowRow): AllowEntry {
  return {
    id: row.id,
    kind: row.kind as AllowKind,
    target: row.target,
    purpose: row.purpose,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listAllow(db: DatabaseSync, kind?: AllowKind): AllowEntry[] {
  const rows = kind
    ? (db
        .prepare("SELECT * FROM exposure_allow WHERE kind = ? ORDER BY kind, target")
        .all(kind) as unknown as AllowRow[])
    : (db
        .prepare("SELECT * FROM exposure_allow ORDER BY kind, target")
        .all() as unknown as AllowRow[]);
  return rows.map(toEntry);
}

export function getAllow(db: DatabaseSync, id: number): AllowEntry | null {
  const row = db.prepare("SELECT * FROM exposure_allow WHERE id = ?").get(id) as
    | AllowRow
    | undefined;
  return row ? toEntry(row) : null;
}

export function upsertAllow(db: DatabaseSync, input: AllowInput): AllowEntry {
  const now = Date.now();
  const purpose = (input.purpose ?? "").trim();
  db.prepare(
    `INSERT INTO exposure_allow (kind, target, purpose, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(kind, target) DO UPDATE SET purpose = excluded.purpose, updated_at = excluded.updated_at`,
  ).run(input.kind, input.target, purpose, now, now);
  const row = db
    .prepare("SELECT * FROM exposure_allow WHERE kind = ? AND target = ?")
    .get(input.kind, input.target) as unknown as AllowRow;
  return toEntry(row);
}

export function deleteAllow(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM exposure_allow WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function countAllow(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM exposure_allow").get() as
    | { n: number }
    | undefined;
  return row?.n ?? 0;
}
