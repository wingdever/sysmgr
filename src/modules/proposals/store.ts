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
  executor: string;
  executor_ref: string | null;
  dispatch_at: number | null;
  revoked_at: number | null;
  paused_at: number | null;
  progress: string | null;
  progress_at: number | null;
  resume_session_id: string | null;
  resume_count: number;
  decision_approval: string | null;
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
    executor: row.executor === "codebuddy" ? "codebuddy" : "helper",
    executorRef: row.executor_ref,
    dispatchAt: row.dispatch_at,
    pausedAt: row.paused_at,
    progress: row.progress ? parseJson<unknown>(row.progress, null) : null,
    progressAt: row.progress_at,
    resumeCount: row.resume_count ?? 0,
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
  executor: "helper" | "codebuddy";
  supersedes: number | null;
  createdAt: number;
  expiresAt: number;
}

export function insertProposal(db: DatabaseSync, input: InsertProposal): number {
  const result = db
    .prepare(
      `INSERT INTO proposal
         (action, args, args_hash, facts, analysis, rollback, source, executor, status, supersedes, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      input.action,
      input.argsJson,
      input.argsHash,
      input.factsJson,
      input.analysis,
      input.rollback,
      input.source,
      input.executor,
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
    /** 设备签名的完整批准对象（原样保存，供移交的执行者调用助手时使用）。 */
    approvalJson: string;
    now: number;
    closedAt: number | null;
    dispatchAt?: number | null;
  },
): void {
  db.prepare(
    `UPDATE proposal
        SET status = ?, decision_choice = ?, decision_device = ?, decision_signature = ?,
            decision_approval = ?, decided_at = ?, closed_at = ?, dispatch_at = ?
      WHERE id = ?`,
  ).run(
    decision.status,
    decision.choice,
    decision.device,
    decision.signature,
    decision.approvalJson,
    decision.now,
    decision.closedAt,
    decision.dispatchAt ?? null,
    id,
  );
}

/** 已批准、已到移交时间且尚未移交的提议（按移交时间升序）。 */
export function listDueDispatches(db: DatabaseSync, now: number): Proposal[] {
  const rows = db
    .prepare(
      `SELECT * FROM proposal
        WHERE status = 'approved' AND executor = 'codebuddy' AND executor_ref IS NULL
          AND paused_at IS NULL
          AND decision_choice = 'approve' AND dispatch_at IS NOT NULL AND dispatch_at <= ?
        ORDER BY dispatch_at ASC`,
    )
    .all(now) as unknown as ProposalRow[];
  return rows.map(toProposal);
}

/** 记录一次进度快照（可选更新用于恢复的 ACP 会话 id）。 */
export function setProgress(
  db: DatabaseSync,
  id: number,
  info: { progressJson: string; now: number; resumeSessionId?: string | null },
): void {
  if (info.resumeSessionId) {
    db.prepare(
      "UPDATE proposal SET progress = ?, progress_at = ?, resume_session_id = COALESCE(?, resume_session_id) WHERE id = ?",
    ).run(info.progressJson, info.now, info.resumeSessionId, id);
  } else {
    db.prepare("UPDATE proposal SET progress = ?, progress_at = ? WHERE id = ?").run(
      info.progressJson,
      info.now,
      id,
    );
  }
}

/** 标记执行被用户打断（暂停）：保留原 executorRef 便于查看最后一次进度。 */
export function setPaused(
  db: DatabaseSync,
  id: number,
  info: { now: number; progressJson?: string | null; resumeSessionId?: string | null },
): void {
  db.prepare(
    `UPDATE proposal
        SET paused_at = ?, progress = COALESCE(?, progress), progress_at = ?,
            resume_session_id = COALESCE(?, resume_session_id)
      WHERE id = ?`,
  ).run(info.now, info.progressJson ?? null, info.now, info.resumeSessionId ?? null, id);
}

/** 恢复执行：换上新的 assignment，清空暂停与进度，恢复次数 +1。 */
export function setResumed(db: DatabaseSync, id: number, info: { executorRef: string; now: number }): void {
  db.prepare(
    `UPDATE proposal
        SET executor_ref = ?, paused_at = NULL, progress = NULL, progress_at = NULL,
            resume_count = resume_count + 1, dispatch_at = NULL
      WHERE id = ?`,
  ).run(info.executorRef, id);
}

export function getResumeSessionId(db: DatabaseSync, id: number): string | null {
  const row = db.prepare("SELECT resume_session_id FROM proposal WHERE id = ?").get(id) as
    | { resume_session_id: string | null }
    | undefined;
  return row?.resume_session_id ?? null;
}

/** 缓冲期内撤销批准：标 rejected、清空待移交时间、写回撤销结果。 */
export function revokeApproval(
  db: DatabaseSync,
  id: number,
  info: { device: string; signature: string; approvalJson: string; now: number; summary: string },
): void {
  db.prepare(
    `UPDATE proposal
        SET status = 'rejected', decision_choice = 'reject', decision_device = ?, decision_signature = ?,
            decision_approval = ?, decided_at = ?, closed_at = ?, revoked_at = ?, dispatch_at = NULL,
            result = ?
      WHERE id = ?`,
  ).run(
    info.device,
    info.signature,
    info.approvalJson,
    info.now,
    info.now,
    info.now,
    JSON.stringify({ ok: false, summary: info.summary }),
    id,
  );
}

/** 读取批准时保存的原始批准对象（JSON 字符串）；没有则返回 null。 */
export function getDecisionApproval(db: DatabaseSync, id: number): string | null {
  const row = db.prepare("SELECT decision_approval FROM proposal WHERE id = ?").get(id) as
    | { decision_approval: string | null }
    | undefined;
  return row?.decision_approval ?? null;
}

export function setExecutorRef(db: DatabaseSync, id: number, ref: string): void {
  db.prepare("UPDATE proposal SET executor_ref = ? WHERE id = ?").run(ref, id);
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
