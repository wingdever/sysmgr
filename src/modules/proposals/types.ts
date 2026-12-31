/** proposals 模块的领域类型。 */

export type ProposalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "executed"
  | "failed"
  | "rolled_back"
  | "expired"
  | "superseded";

export const PROPOSAL_STATUSES: readonly ProposalStatus[] = [
  "pending",
  "approved",
  "rejected",
  "executed",
  "failed",
  "rolled_back",
  "expired",
  "superseded",
];

export type DecisionChoice = "approve" | "reject";

export interface ProposalResult {
  ok: boolean;
  code?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
  /** 执行者（agent）给出的结果摘要。 */
  summary?: string;
}

export interface Proposal {
  id: number;
  action: string;
  args: Record<string, unknown>;
  argsHash: string;
  facts: unknown[];
  analysis: string;
  rollback: string;
  source: string;
  status: ProposalStatus;
  /** 批准后的执行者：helper（sysmgr 助手）或 codebuddy（移交 CodeBuddy agent）。 */
  executor: "helper" | "codebuddy";
  /** 移交给外部执行者后的引用（如 assignmentId）。 */
  executorRef: string | null;
  /** 计划移交执行者的时间（批准后经过缓冲期）；缓冲期内可撤销。 */
  dispatchAt: number | null;
  /** 执行被用户打断的时间；非空表示已暂停、可恢复。 */
  pausedAt: number | null;
  /** 最近一次取到的执行者进度快照。 */
  progress: unknown;
  progressAt: number | null;
  /** 已恢复执行次数。 */
  resumeCount: number;
  supersedes: number | null;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
  decisionChoice: DecisionChoice | null;
  decisionDevice: string | null;
  executedAt: number | null;
  result: ProposalResult | null;
  closedAt: number | null;
}

export interface ProposalComment {
  id: number;
  proposalId: number;
  author: string;
  body: string;
  createdAt: number;
}

export interface ProposalDetail extends Proposal {
  comments: ProposalComment[];
}

export interface SubmitProposalInput {
  action: string;
  args: Record<string, unknown>;
  facts?: unknown[];
  analysis?: string;
  rollback?: string;
  source?: string;
  supersedes?: number | null;
  /** 有效期（秒）；默认 7 天。 */
  expiresInSec?: number;
}
