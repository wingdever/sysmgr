import type { DatabaseSync } from "node:sqlite";
import type { ClaimInput, KnownPort, PortClaim } from "./types.ts";

// ---------------------------------------------------------------------------
// 端口登记仓储（Model 层的持久化部分）
//
// 只碰 sysmgr 自己的领域数据（port_claim / known_port）；
// 系统状态（谁在监听）由 model.ts 实时获取，项目数据由 projects 模块提供。
// ---------------------------------------------------------------------------

interface ClaimRow {
  id: number;
  port: number;
  protocol: string;
  purpose: string;
  description: string;
  project_id: number | null;
  unit: string | null;
  source: string;
  created_at: number;
  updated_at: number;
}

function toClaim(row: ClaimRow): PortClaim {
  return {
    id: row.id,
    port: row.port,
    protocol: row.protocol,
    purpose: row.purpose,
    description: row.description,
    projectId: row.project_id,
    unit: row.unit,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 全部端口登记。 */
export function listClaims(db: DatabaseSync): PortClaim[] {
  const rows = db
    .prepare(
      `SELECT id, port, protocol, purpose, description, project_id, unit, source,
              created_at, updated_at
         FROM port_claim
        ORDER BY port, protocol`,
    )
    .all() as unknown as ClaimRow[];
  return rows.map(toClaim);
}

/** 取一条登记：协议精确匹配，或协议为 'both' 的登记。 */
export function getClaim(db: DatabaseSync, protocol: string, port: number): PortClaim | null {
  const row = db
    .prepare(
      `SELECT id, port, protocol, purpose, description, project_id, unit, source,
              created_at, updated_at
         FROM port_claim
        WHERE port = ? AND protocol IN (?, 'both')
        ORDER BY protocol = ? DESC
        LIMIT 1`,
    )
    .get(port, protocol, protocol) as ClaimRow | undefined;
  return row ? toClaim(row) : null;
}

/** 新增或更新一条登记（自然键：port + protocol）。 */
export function upsertClaim(db: DatabaseSync, input: ClaimInput): PortClaim {
  const now = Date.now();
  const description = input.description ?? "";
  const projectId = input.projectId ?? null;
  const unit = input.unit ?? null;
  const source = input.source ?? "manual";

  db.prepare(
    `INSERT INTO port_claim
       (port, protocol, purpose, description, project_id, unit, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(port, protocol) DO UPDATE SET
       purpose     = excluded.purpose,
       description = excluded.description,
       project_id  = excluded.project_id,
       unit        = excluded.unit,
       source      = excluded.source,
       updated_at  = excluded.updated_at`,
  ).run(input.port, input.protocol, input.purpose, description, projectId, unit, source, now, now);

  const saved = getClaim(db, input.protocol, input.port);
  if (!saved) throw new Error("端口登记写入失败");
  return saved;
}

/** 删除一条登记（自然键）。返回是否真的删掉了。 */
export function deleteClaim(db: DatabaseSync, protocol: string, port: number): boolean {
  const result = db
    .prepare("DELETE FROM port_claim WHERE port = ? AND protocol = ?")
    .run(port, protocol);
  return Number(result.changes) > 0;
}

// ---------------------------------------------------------------------------
// 常见端口（known_port）
// ---------------------------------------------------------------------------

export function listKnownPorts(db: DatabaseSync): KnownPort[] {
  return db
    .prepare("SELECT port, protocol, name, description FROM known_port ORDER BY port, protocol")
    .all() as unknown as KnownPort[];
}

export function findKnownPort(db: DatabaseSync, protocol: string, port: number): KnownPort | null {
  const row = db
    .prepare(
      "SELECT port, protocol, name, description FROM known_port WHERE port = ? AND protocol = ?",
    )
    .get(port, protocol) as KnownPort | undefined;
  return row ?? null;
}
