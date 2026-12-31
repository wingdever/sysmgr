import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { argsHashOf, canonicalizeJson, verifyApproval } from "../../core/approval.ts";
import { config } from "../../core/config.ts";
import { callAgent } from "../../core/privileged.ts";
import {
  getAction,
  requiresApproval,
  validateActionArgs,
  validateProposalFacts,
} from "./catalog.ts";
import {
  cancelExecutorAssignment,
  dispatchToCodebuddy,
  fetchExecutorProgress,
  type DispatchOutcome,
  type ExecutorProgressOutcome,
} from "./dispatch.ts";
import * as store from "./store.ts";
import type {
  Proposal,
  ProposalComment,
  ProposalDetail,
  ProposalResult,
  ProposalStatus,
  SubmitProposalInput,
} from "./types.ts";

export const DEFAULT_EXPIRES_SEC = 7 * 24 * 3600;
export const MIN_EXPIRES_SEC = 60;
export const MAX_EXPIRES_SEC = 30 * 24 * 3600;

export type SubmitOutcome = { ok: true; proposal: Proposal } | { ok: false; error: string };

/** 提交一条新的高风险动作提议（只接受 approval 级动作；参数经静态校验并规范化）。 */
export function submitProposal(
  db: DatabaseSync,
  input: SubmitProposalInput,
  now = Date.now(),
): SubmitOutcome {
  const def = getAction(input.action);
  if (!def) return { ok: false, error: `未登记的动作：${input.action}` };
  if (!requiresApproval(input.action)) {
    return { ok: false, error: `动作 ${input.action} 属于自动执行（低风险），无需提议` };
  }
  const validated = validateActionArgs(input.action, input.args);
  if (!validated.ok) return { ok: false, error: validated.error };

  const checkedFacts = validateProposalFacts(input.action, input.facts ?? []);
  if (!checkedFacts.ok) return { ok: false, error: checkedFacts.error };

  const analysis = typeof input.analysis === "string" ? input.analysis.trim() : "";
  if (analysis.length > 2000) {
    return {
      ok: false,
      error: "analysis 过长（≤2000 字符）：只写本动作的依据与影响，其余问题请写进审查报告或另提提议",
    };
  }

  let argsJson: string;
  let argsHash: string;
  try {
    argsJson = canonicalizeJson(validated.args);
    argsHash = argsHashOf(validated.args);
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }

  const expiresInSec = Math.min(
    MAX_EXPIRES_SEC,
    Math.max(MIN_EXPIRES_SEC, Math.trunc(input.expiresInSec ?? DEFAULT_EXPIRES_SEC)),
  );
  const facts = checkedFacts.facts;
  const rollback = typeof input.rollback === "string" ? input.rollback.slice(0, 4000) : "";
  const source = typeof input.source === "string" ? input.source.slice(0, 200) : "";

  let supersedes: number | null = null;
  if (input.supersedes !== undefined && input.supersedes !== null) {
    if (!Number.isInteger(input.supersedes) || input.supersedes <= 0) {
      return { ok: false, error: "supersedes 必须是正整数" };
    }
    store.expirePending(db, now, input.supersedes);
    const old = store.getProposal(db, input.supersedes);
    if (!old) return { ok: false, error: `被替代的提议不存在：${input.supersedes}` };
    if (old.status !== "pending" && old.status !== "expired") {
      return { ok: false, error: `提议 ${old.id} 已是 ${old.status}，不能被替代` };
    }
    supersedes = old.id;
  }

  const id = store.insertProposal(db, {
    action: input.action,
    argsJson,
    argsHash,
    factsJson: JSON.stringify(facts),
    analysis,
    rollback,
    source,
    executor: def.executor,
    supersedes,
    createdAt: now,
    expiresAt: now + expiresInSec * 1000,
  });
  if (supersedes !== null) store.markSuperseded(db, supersedes, now);
  return { ok: true, proposal: store.getProposal(db, id) as Proposal };
}

/** 列出提议（先做惰性过期）。 */
export function listProposals(
  db: DatabaseSync,
  opts: { status?: ProposalStatus; limit?: number; offset?: number } = {},
  now = Date.now(),
): Proposal[] {
  store.expirePending(db, now);
  return store.listProposals(db, opts);
}

/** 提议详情（含意见）。 */
export function proposalDetail(db: DatabaseSync, id: number, now = Date.now()): ProposalDetail | null {
  store.expirePending(db, now, id);
  const proposal = store.getProposal(db, id);
  if (!proposal) return null;
  return { ...proposal, comments: store.listComments(db, id) };
}

/** 给提议追加意见（附件，不改变提议内容与状态）。 */
export function commentOnProposal(
  db: DatabaseSync,
  id: number,
  author: string,
  body: string,
  now = Date.now(),
): { ok: true; comment: ProposalComment } | { ok: false; status: number; error: string } {
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  const text = body.trim();
  if (!text) return { ok: false, status: 400, error: "意见内容不能为空" };
  if (text.length > 4000) return { ok: false, status: 400, error: "意见过长（≤4000 字符）" };
  const subject = author.trim().slice(0, 100) || "anonymous";
  return { ok: true, comment: store.addComment(db, id, subject, text, now) };
}

export interface DecideOptions {
  now?: number;
  authorizedKeysText?: string;
  /** 测试可注入；默认经特权助手执行（助手侧还会独立验签并记录单次使用）。 */
  execute?: (request: {
    action: string;
    args: Record<string, unknown>;
    approval: unknown;
  }) => Promise<ProposalResult>;
  /** 测试可注入；默认把提议移交给 CodeBuddy（codebuddy-service 的 assignments）。 */
  dispatch?: (proposal: Proposal) => Promise<DispatchOutcome>;
  /** 缓冲期（秒）；默认 config.approvalGraceSec，0 表示批准后立即移交。 */
  graceSec?: number;
}

export type DecideOutcome =
  | { ok: true; proposal: ProposalDetail }
  | { ok: false; status: number; error: string; code?: string };

const MAX_RESULT_TEXT = 4000;

function truncateText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  return text.length > MAX_RESULT_TEXT ? `${text.slice(0, MAX_RESULT_TEXT)}…（已截断）` : text;
}

async function defaultExecute(request: {
  action: string;
  args: Record<string, unknown>;
  approval: unknown;
}): Promise<ProposalResult> {
  try {
    const reply = await callAgent(
      {
        action: request.action,
        args: request.args,
        approval: request.approval,
      },
      1_800_000,
    );
    return {
      ok: reply.ok,
      code: reply.code,
      stdout: truncateText(reply.stdout),
      stderr: truncateText(reply.stderr),
      ...(reply.error ? { error: reply.error } : {}),
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/**
 * 用设备批准签名决定一条提议：
 * - reject → 直接标拒绝；
 * - approve → 标批准并经特权助手执行（助手独立验签、查单次使用），结果写回提议。
 */
export async function decideProposal(
  db: DatabaseSync,
  id: number,
  approvalInput: unknown,
  opts: DecideOptions = {},
): Promise<DecideOutcome> {
  const now = opts.now ?? Date.now();
  store.expirePending(db, now, id);
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (proposal.status !== "pending") {
    return {
      ok: false,
      status: 409,
      error: `提议当前状态为 ${proposal.status}，不可再决定`,
      code: "proposal_not_pending",
    };
  }

  let authorizedKeysText = opts.authorizedKeysText;
  if (authorizedKeysText === undefined) {
    try {
      authorizedKeysText = readFileSync(config.authorizedKeys, "utf8");
    } catch {
      return { ok: false, status: 500, error: `无法读取设备授权公钥表：${config.authorizedKeys}` };
    }
  }

  const verified = verifyApproval({
    approval: approvalInput,
    action: proposal.action,
    args: proposal.args,
    authorizedKeysText,
    now,
  });
  if (!verified.ok) {
    return { ok: false, status: 400, error: verified.message, code: verified.code };
  }
  if (verified.approval.proposalId !== proposal.id) {
    return {
      ok: false,
      status: 400,
      error: "批准的提议 id 与目标提议不一致",
      code: "approval_mismatch",
    };
  }

  const choice = verified.approval.choice;
  const graceSec = Math.max(0, opts.graceSec ?? config.approvalGraceSec);
  const deferred = choice === "approve" && proposal.executor === "codebuddy" && graceSec > 0;
  const dispatchAt = choice === "approve" && proposal.executor === "codebuddy" ? now + graceSec * 1000 : null;
  store.setDecision(db, id, {
    status: choice === "approve" ? "approved" : "rejected",
    choice,
    device: verified.device,
    signature: verified.approval.signature,
    approvalJson: JSON.stringify(approvalInput),
    now,
    closedAt: choice === "reject" ? now : null,
    dispatchAt,
  });

  if (choice === "approve") {
    if (proposal.executor === "codebuddy") {
      // 复杂操作：批准后把提议移交给 CodeBuddy agent；
      // 有缓冲期时先等 dispatchAt（缓冲期内可撤销），由 dispatchDueProposals 派工。
      if (!deferred) {
        const dispatch = opts.dispatch ?? dispatchToCodebuddy;
        const outcome = await dispatch({
          ...proposal,
          status: "approved",
          decisionChoice: choice,
          decisionDevice: verified.device,
          decidedAt: now,
          dispatchAt,
        });
        if (!outcome.ok) {
          store.setExecutionResult(db, id, { ok: false, error: outcome.error }, Date.now());
        } else {
          store.setExecutorRef(db, id, outcome.assignmentId);
        }
      }
    } else {
      // 简单原子动作：由 sysmgr 特权助手执行
      const execute = opts.execute ?? defaultExecute;
      const result = await execute({
        action: proposal.action,
        args: proposal.args,
        approval: approvalInput,
      });
      store.setExecutionResult(db, id, result, Date.now());
    }
  }
  return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
}

const dispatchInFlight = new Set<number>();

/**
 * 派发已到移交时间（缓冲期结束）的已批准提议；由进程内定时器周期调用。
 * 返回本轮处理条数。
 */
export async function dispatchDueProposals(
  db: DatabaseSync,
  now = Date.now(),
  opts: { dispatch?: (proposal: Proposal) => Promise<DispatchOutcome> } = {},
): Promise<number> {
  const due = store.listDueDispatches(db, now);
  let handled = 0;
  for (const proposal of due) {
    if (dispatchInFlight.has(proposal.id)) continue;
    dispatchInFlight.add(proposal.id);
    try {
      // 二次确认：读最新状态，避免已被撤销/已派工
      const current = store.getProposal(db, proposal.id);
      if (!current || current.status !== "approved" || current.executorRef !== null) continue;
      const dispatch = opts.dispatch ?? dispatchToCodebuddy;
      const outcome = await dispatch(current);
      if (!outcome.ok) {
        store.setExecutionResult(db, proposal.id, { ok: false, error: outcome.error }, Date.now());
      } else {
        store.setExecutorRef(db, proposal.id, outcome.assignmentId);
      }
      handled += 1;
    } finally {
      dispatchInFlight.delete(proposal.id);
    }
  }
  return handled;
}

/**
 * 请求执行中提议的进度：向 codebuddy-service 取该 assignment 的进度快照并存入提议。
 * 若执行者已产出最终报告但尚未回写动作结果，则据报告状态收尾（ready → executed，否则 failed）。
 */
export async function refreshProposalProgress(
  db: DatabaseSync,
  id: number,
  opts: { now?: number; fetchProgress?: (assignmentId: string) => Promise<ExecutorProgressOutcome> } = {},
): Promise<DecideOutcome> {
  const now = opts.now ?? Date.now();
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (!proposal.executorRef) return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
  const fetchProgress = opts.fetchProgress ?? fetchExecutorProgress;
  const res = await fetchProgress(proposal.executorRef);
  if (res.ok) {
    const prog = (res.progress ?? null) as { acpSessionId?: string } | null;
    const report = (res.report ?? null) as { acpSessionId?: string; status?: string; summary?: string } | null;
    const snapshot = prog ?? (report ? { state: "reported", report } : null);
    const resumeSessionId = prog?.acpSessionId ?? report?.acpSessionId ?? null;
    if (snapshot) {
      store.setProgress(db, id, { progressJson: JSON.stringify(snapshot), now, resumeSessionId });
    }
    if (!res.active && report && proposal.status === "approved" && proposal.result === null) {
      store.setExecutionResult(
        db,
        id,
        {
          ok: report.status === "ready",
          summary: String(report.summary ?? "").slice(0, 2000),
        },
        now,
      );
    }
  }
  return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
}

export interface InterruptOptions {
  now?: number;
  fetchProgress?: (assignmentId: string) => Promise<ExecutorProgressOutcome>;
  cancel?: (assignmentId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}

/** 打断执行中的提议：取消 executor 正在跑的 assignment，并记录暂停点（可恢复）。 */
export async function interruptProposal(
  db: DatabaseSync,
  id: number,
  opts: InterruptOptions = {},
): Promise<DecideOutcome> {
  const now = opts.now ?? Date.now();
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (
    proposal.status !== "approved" ||
    proposal.executor !== "codebuddy" ||
    !proposal.executorRef ||
    proposal.pausedAt !== null
  ) {
    return { ok: false, status: 409, error: "提议当前不在执行中", code: "proposal_not_running" };
  }
  const fetchProgress = opts.fetchProgress ?? fetchExecutorProgress;
  const cancel = opts.cancel ?? cancelExecutorAssignment;
  const before = await fetchProgress(proposal.executorRef);
  const cancelled = await cancel(proposal.executorRef);
  if (!cancelled.ok) return { ok: false, status: 502, error: cancelled.error, code: "cancel_failed" };
  const prog = (before.ok ? before.progress : null) as { acpSessionId?: string } | null;
  store.setPaused(db, id, {
    now,
    progressJson: before.ok && before.progress ? JSON.stringify(before.progress) : null,
    resumeSessionId: prog?.acpSessionId ?? null,
  });
  return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
}

/** 恢复已暂停的提议：以保存的 ACP 会话 id 继续，派发新的 assignment。 */
export async function resumeProposal(
  db: DatabaseSync,
  id: number,
  opts: { now?: number; dispatch?: (proposal: Proposal) => Promise<DispatchOutcome> } = {},
): Promise<DecideOutcome> {
  const now = opts.now ?? Date.now();
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (proposal.status !== "approved" || proposal.executor !== "codebuddy" || proposal.pausedAt === null) {
    return { ok: false, status: 409, error: "提议当前未暂停，不能恢复", code: "proposal_not_paused" };
  }
  const resumeSessionId = store.getResumeSessionId(db, id);
  const dispatch = opts.dispatch ?? ((p: Proposal) => dispatchToCodebuddy(p, { resumeSessionId }));
  const outcome = await dispatch(proposal);
  if (!outcome.ok) return { ok: false, status: 502, error: outcome.error, code: "dispatch_failed" };
  store.setResumed(db, id, { executorRef: outcome.assignmentId, now });
  return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
}

/** 缓冲期内撤销批准：需要设备签名（签名为 reject，绑定同一提议），仅对尚未移交的 agent 执行者提议有效。 */
export async function revokeProposal(
  db: DatabaseSync,
  id: number,
  approvalInput: unknown,
  opts: { now?: number; authorizedKeysText?: string } = {},
): Promise<DecideOutcome> {
  const now = opts.now ?? Date.now();
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (
    proposal.status !== "approved" ||
    proposal.executor !== "codebuddy" ||
    proposal.executorRef !== null
  ) {
    return {
      ok: false,
      status: 409,
      error: "当前不在可撤销的缓冲期内（已移交执行者或已结束）",
      code: "proposal_not_revocable",
    };
  }
  let authorizedKeysText = opts.authorizedKeysText;
  if (authorizedKeysText === undefined) {
    try {
      authorizedKeysText = readFileSync(config.authorizedKeys, "utf8");
    } catch {
      return { ok: false, status: 500, error: `无法读取设备授权公钥表：${config.authorizedKeys}` };
    }
  }
  const verified = verifyApproval({
    approval: approvalInput,
    action: proposal.action,
    args: proposal.args,
    authorizedKeysText,
    now,
  });
  if (!verified.ok) return { ok: false, status: 400, error: verified.message, code: verified.code };
  if (verified.approval.proposalId !== proposal.id) {
    return { ok: false, status: 400, error: "批准的提议 id 与目标提议不一致", code: "approval_mismatch" };
  }
  if (verified.approval.choice !== "reject") {
    return { ok: false, status: 400, error: "撤销批准需要签名为 reject", code: "approval_invalid" };
  }
  store.revokeApproval(db, id, {
    device: verified.device,
    signature: verified.approval.signature,
    approvalJson: JSON.stringify(approvalInput),
    now,
    summary: "批准已在缓冲期内撤销",
  });
  return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
}

/**
 * 执行者（agent）执行已批准提议的动作：使用批准时保存的设备签名批准对象调用特权助手。
 * 仅允许对「已批准、非 helper 执行」的提议调用。
 */
export async function runApprovedProposal(
  db: DatabaseSync,
  id: number,
  opts: { execute?: DecideOptions["execute"]; now?: number } = {},
): Promise<DecideOutcome> {
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (proposal.status !== "approved") {
    return {
      ok: false,
      status: 409,
      error: `提议当前状态为 ${proposal.status}，不可执行（需要 approved）`,
      code: "proposal_not_approved",
    };
  }
  const approvalJson = store.getDecisionApproval(db, id);
  if (!approvalJson) {
    return { ok: false, status: 409, error: "缺少批准记录，无法执行", code: "approval_missing" };
  }
  let approval: unknown;
  try {
    approval = JSON.parse(approvalJson);
  } catch {
    return { ok: false, status: 500, error: "批准记录损坏", code: "approval_invalid" };
  }
  const execute = opts.execute ?? defaultExecute;
  const result = await execute({ action: proposal.action, args: proposal.args, approval });
  store.setExecutionResult(db, id, result, opts.now ?? Date.now());
  return { ok: true, proposal: proposalDetail(db, id, opts.now ?? Date.now()) as ProposalDetail };
}

const runInFlight = new Set<number>();

export type RunOutcome =
  | { ok: true; accepted?: boolean; proposal: ProposalDetail }
  | { ok: false; status: number; error: string; code?: string };

/**
 * 执行者的非阻塞入口：校验后立即返回 accepted，动作在后台由特权助手执行并回写结果。
 * 这样执行者（CodeBuddy）的命令超时不会中断长时间动作（如 apt 升级）。
 */
export function startApprovedProposalRun(
  db: DatabaseSync,
  id: number,
  opts: { execute?: DecideOptions["execute"] } = {},
): RunOutcome {
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (proposal.status !== "approved") {
    return {
      ok: false,
      status: 409,
      error: `提议当前状态为 ${proposal.status}，不可执行（需要 approved）`,
      code: "proposal_not_approved",
    };
  }
  if (proposal.pausedAt !== null) {
    return { ok: false, status: 409, error: "提议已暂停，请先恢复再执行", code: "proposal_paused" };
  }
  if (runInFlight.has(id)) {
    return { ok: false, status: 409, error: "该提议的动作正在执行中", code: "proposal_run_in_flight" };
  }
  const approvalJson = store.getDecisionApproval(db, id);
  if (!approvalJson) {
    return { ok: false, status: 409, error: "缺少批准记录，无法执行", code: "approval_missing" };
  }
  let approval: unknown;
  try {
    approval = JSON.parse(approvalJson);
  } catch {
    return { ok: false, status: 500, error: "批准记录损坏", code: "approval_invalid" };
  }
  const execute = opts.execute ?? defaultExecute;
  runInFlight.add(id);
  void execute({ action: proposal.action, args: proposal.args, approval })
    .then((result) => {
      store.setExecutionResult(db, id, result, Date.now());
    })
    .catch((error: unknown) => {
      store.setExecutionResult(db, id, { ok: false, error: (error as Error).message }, Date.now());
    })
    .finally(() => {
      runInFlight.delete(id);
    });
  return { ok: true, accepted: true, proposal: proposalDetail(db, id) as ProposalDetail };
}

/** 执行者（agent）回写结束结果（例如判断不应执行）：仅允许对已批准的提议调用。 */
export function finishProposal(
  db: DatabaseSync,
  id: number,
  outcome: { ok: boolean; summary: string },
  now = Date.now(),
): DecideOutcome {
  const proposal = store.getProposal(db, id);
  if (!proposal) return { ok: false, status: 404, error: "提议不存在" };
  if (proposal.status !== "approved") {
    return {
      ok: false,
      status: 409,
      error: `提议当前状态为 ${proposal.status}，不可回写结果（需要 approved）`,
      code: "proposal_not_approved",
    };
  }
  store.setExecutionResult(db, id, { ok: outcome.ok, summary: outcome.summary }, now);
  return { ok: true, proposal: proposalDetail(db, id, now) as ProposalDetail };
}
