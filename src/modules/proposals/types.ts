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
