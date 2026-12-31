import type { DatabaseSync } from "node:sqlite";
import type {
  DecisionChoice,
  Proposal,
  ProposalComment,
  ProposalResult,
  ProposalStatus,
} from "./types.ts";

interface ProposalRow {
  id: number;
  action: string;
  args: string;
  args_hash: string;
  facts: string;
  analysis: string;
  rollback: string;
  source: string;
  status: string;
  supersedes: number | null;
  created_at: number;
  expires_at: number;
  decided_at: number | null;
  decision_choice: string | null;
  decision_device: string | null;
  decision_signature: string | null;
  executed_at: number | null;
  result: string | null;
  closed_at: number | null;
}

interface CommentRow {
  id: number;
  proposal_id: number;
  author: string;
  body: string;
  created_at: number;
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (text === null) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function toProposal(row: ProposalRow): Proposal {
  return {
    id: row.id,
    action: row.action,
    args: parseJson<Record<string, unknown>>(row.args, {}),
    argsHash: row.args_hash,
    facts: parseJson<unknown[]>(row.facts, []),
    analysis: row.analysis,
    rollback: row.rollback,
    source: row.source,
    status: row.status as ProposalStatus,
    supersedes: row.supersedes,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
    decisionChoice: (row.decision_choice as DecisionChoice | null) ?? null,
    decisionDevice: row.decision_device,
    executedAt: row.executed_at,
    result: row.result ? parseJson<ProposalResult>(row.result, { ok: false }) : null,
    closedAt: row.closed_at,
  };
}

function toComment(row: CommentRow): ProposalComment {
  return {
    id: row.id,
    proposalId: row.proposal_id,
    author: row.author,
    body: row.body,
    createdAt: row.created_at,
  };
}

export interface InsertProposal {
  action: string;
  argsJson: string;
  argsHash: string;
  factsJson: string;
  analysis: string;
  rollback: string;
  source: string;
  supersedes: number | null;
  createdAt: number;
  expiresAt: number;
}

export function insertProposal(db: DatabaseSync, input: InsertProposal): number {
  const result = db
    .prepare(
      `INSERT INTO proposal
         (action, args, args_hash, facts, analysis, rollback, source, status, supersedes, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      input.action,
      input.argsJson,
      input.argsHash,
      input.factsJson,
      input.analysis,
      input.rollback,
      input.source,
      input.supersedes,
      input.createdAt,
      input.expiresAt,
    );
  return Number(result.lastInsertRowid);
}

export function getProposal(db: DatabaseSync, id: number): Proposal | null {
  const row = db.prepare("SELECT * FROM proposal WHERE id = ?").get(id) as
    | ProposalRow
    | undefined;
  return row ? toProposal(row) : null;
}

export function listProposals(
  db: DatabaseSync,
  opts: { status?: ProposalStatus; limit?: number; offset?: number } = {},
): Proposal[] {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const rows = opts.status
    ? (db
        .prepare("SELECT * FROM proposal WHERE status = ? ORDER BY id DESC LIMIT ? OFFSET ?")
        .all(opts.status, limit, offset) as unknown as ProposalRow[])
    : (db
        .prepare("SELECT * FROM proposal ORDER BY id DESC LIMIT ? OFFSET ?")
        .all(limit, offset) as unknown as ProposalRow[]);
  return rows.map(toProposal);
}

export function countProposals(db: DatabaseSync, status?: ProposalStatus): number {
  const row = status
    ? (db.prepare("SELECT COUNT(*) AS n FROM proposal WHERE status = ?").get(status) as
        | { n: number }
        | undefined)
    : (db.prepare("SELECT COUNT(*) AS n FROM proposal").get() as { n: number } | undefined);
  return row?.n ?? 0;
}

/** 把已到期的 pending 提议标为 expired；返回受影响条数。 */
export function expirePending(db: DatabaseSync, now: number, id?: number): number {
  if (id !== undefined) {
    const result = db
      .prepare(
        "UPDATE proposal SET status = 'expired', closed_at = ? WHERE id = ? AND status = 'pending' AND expires_at < ?",
      )
      .run(now, id, now);
    return Number(result.changes);
  }
  const result = db
    .prepare(
      "UPDATE proposal SET status = 'expired', closed_at = ? WHERE status = 'pending' AND expires_at < ?",
    )
    .run(now, now);
  return Number(result.changes);
}

/** 把仍待议（或已过期）的旧提议标为被替代。 */
export function markSuperseded(db: DatabaseSync, id: number, now: number): boolean {
  const result = db
    .prepare(
      "UPDATE proposal SET status = 'superseded', closed_at = ? WHERE id = ? AND status IN ('pending','expired')",
    )
    .run(now, id);
  return Number(result.changes) > 0;
}

export function setDecision(
  db: DatabaseSync,
  id: number,
  decision: {
    status: ProposalStatus;
    choice: DecisionChoice;
    device: string;
    signature: string;
    now: number;
    closedAt: number | null;
  },
): void {
  db.prepare(
    `UPDATE proposal
        SET status = ?, decision_choice = ?, decision_device = ?, decision_signature = ?,
            decided_at = ?, closed_at = ?
      WHERE id = ?`,
  ).run(
    decision.status,
    decision.choice,
    decision.device,
    decision.signature,
    decision.now,
    decision.closedAt,
    id,
  );
}

export function setExecutionResult(
  db: DatabaseSync,
  id: number,
  result: ProposalResult,
  now: number,
): void {
  const status: ProposalStatus = result.ok ? "executed" : "failed";
  db.prepare(
    "UPDATE proposal SET status = ?, result = ?, executed_at = ?, closed_at = ? WHERE id = ?",
  ).run(status, JSON.stringify(result), now, now, id);
}

export function addComment(
  db: DatabaseSync,
  proposalId: number,
  author: string,
  body: string,
  now: number,
): ProposalComment {
  const result = db
    .prepare(
      "INSERT INTO proposal_comment (proposal_id, author, body, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(proposalId, author, body, now);
  return {
    id: Number(result.lastInsertRowid),
    proposalId,
    author,
    body,
    createdAt: now,
  };
}

export function listComments(db: DatabaseSync, proposalId: number): ProposalComment[] {
  const rows = db
    .prepare("SELECT * FROM proposal_comment WHERE proposal_id = ? ORDER BY id ASC")
    .all(proposalId) as unknown as CommentRow[];
  return rows.map(toComment);
}
