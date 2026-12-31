import type { Route } from "../../core/types.ts";
import { callAgent } from "../../core/privileged.ts";
import { ACTIONS, getAction, validateActionArgs } from "./catalog.ts";
import { computeCandidates } from "./candidates.ts";
import * as model from "./model.ts";
import { PROPOSAL_STATUSES, type ProposalStatus } from "./types.ts";

/** proposals 模块的 Controller 路由。命名空间：/api/proposals/ */

function badRequest(message: string, extra: Record<string, unknown> = {}) {
  return { status: 400, body: { error: message, ...extra } } as const;
}

function parseId(raw: string | undefined): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const proposalRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/proposals/actions",
    handler: () => ({ body: { actions: ACTIONS } }),
  },
  {
    // 确定性候选：由 sysmgr 事实算出的值得关注 / 值得提议的条目
    method: "GET",
    path: "/api/proposals/candidates",
    handler: async (ctx) => ({ body: { items: await computeCandidates(ctx.db) } }),
  },
  {
    // 低风险自动动作的直接执行入口（只接受 tier = auto 的动作）
    method: "POST",
    path: "/api/proposals/auto",
    handler: async (ctx) => {
      const body = ctx.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return badRequest("请求体必须是 JSON 对象");
      }
      const raw = body as Record<string, unknown>;
      const action = typeof raw.action === "string" ? raw.action : "";
      const args =
        typeof raw.args === "object" && raw.args !== null && !Array.isArray(raw.args)
          ? (raw.args as Record<string, unknown>)
          : {};
      const def = getAction(action);
      if (!def) return badRequest(`未登记的动作：${action}`);
      if (def.tier !== "auto") {
        return badRequest(`动作 ${action} 属于高风险（需设备批准签名），请提交提议并等待签名决定`);
      }
      const validated = validateActionArgs(action, args);
      if (!validated.ok) return badRequest(validated.error);
      try {
        const reply = await callAgent({ action, args: validated.args }, 600_000);
        return { body: { action, args: validated.args, ...reply } };
      } catch (error) {
        return {
          status: 502,
          body: { ok: false, code: 1, stdout: "", stderr: "", error: (error as Error).message },
        };
      }
    },
  },
  {
    method: "GET",
    path: "/api/proposals",
    handler: (ctx) => {
      const rawStatus = (ctx.url.searchParams.get("status") ?? "").trim();
      if (rawStatus && !PROPOSAL_STATUSES.includes(rawStatus as ProposalStatus)) {
        return badRequest(`status 必须是 ${PROPOSAL_STATUSES.join(" / ")} 之一`);
      }
      const limit = Math.min(200, Math.max(1, Number(ctx.url.searchParams.get("limit") ?? 50) || 50));
      const offset = Math.max(0, Number(ctx.url.searchParams.get("offset") ?? 0) || 0);
      const items = model.listProposals(ctx.db, {
        status: rawStatus ? (rawStatus as ProposalStatus) : undefined,
        limit,
        offset,
      });
      return { body: { total: items.length, items } };
    },
  },
  {
    method: "POST",
    path: "/api/proposals",
    handler: (ctx) => {
      const body = ctx.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return badRequest("请求体必须是 JSON 对象");
      }
      const raw = body as Record<string, unknown>;
      const outcome = model.submitProposal(ctx.db, {
        action: typeof raw.action === "string" ? raw.action : "",
        args: typeof raw.args === "object" && raw.args !== null && !Array.isArray(raw.args)
          ? (raw.args as Record<string, unknown>)
          : {},
        facts: Array.isArray(raw.facts) ? raw.facts : [],
        analysis: typeof raw.analysis === "string" ? raw.analysis : "",
        rollback: typeof raw.rollback === "string" ? raw.rollback : "",
        source: typeof raw.source === "string" ? raw.source : "",
        supersedes: typeof raw.supersedes === "number" ? raw.supersedes : null,
        expiresInSec: typeof raw.expiresInSec === "number" ? raw.expiresInSec : undefined,
      });
      if (!outcome.ok) return badRequest(outcome.error);
      return { body: outcome.proposal };
    },
  },
  {
    method: "GET",
    path: "/api/proposals/:id",
    handler: (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const detail = model.proposalDetail(ctx.db, id);
      if (!detail) return { status: 404, body: { error: "提议不存在" } };
      return { body: detail };
    },
  },
  {
    method: "POST",
    path: "/api/proposals/:id/comments",
    handler: (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const body = ctx.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return badRequest("请求体必须是 JSON 对象");
      }
      const raw = body as Record<string, unknown>;
      const outcome = model.commentOnProposal(
        ctx.db,
        id,
        typeof raw.author === "string" ? raw.author : "",
        typeof raw.body === "string" ? raw.body : "",
      );
      if (!outcome.ok) return { status: outcome.status, body: { error: outcome.error } };
      return { body: outcome.comment };
    },
  },
  {
    // 请求执行中提议的进度（向 codebuddy-service 取快照并回存）
    method: "GET",
    path: "/api/proposals/:id/progress",
    handler: async (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const outcome = await model.refreshProposalProgress(ctx.db, id);
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: outcome.proposal };
    },
  },
  {
    // 暂时打断执行中的提议（取消 assignment，记录暂停点，可恢复）
    method: "POST",
    path: "/api/proposals/:id/interrupt",
    handler: async (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const outcome = await model.interruptProposal(ctx.db, id);
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: outcome.proposal };
    },
  },
  {
    // 恢复被暂停的提议（以保存的 ACP 会话继续）
    method: "POST",
    path: "/api/proposals/:id/resume",
    handler: async (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const outcome = await model.resumeProposal(ctx.db, id);
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: outcome.proposal };
    },
  },
  {
    // 执行者（agent）执行已批准提议的动作
    method: "POST",
    path: "/api/proposals/:id/run",
    handler: async (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      // 非阻塞：立即返回 accepted，动作在后台由特权助手执行并回写结果
      const outcome = model.startApprovedProposalRun(ctx.db, id);
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: { accepted: true, ...outcome.proposal } };
    },
  },
  {
    // 执行者（agent）回写结束结果（例如判断不应执行）
    method: "POST",
    path: "/api/proposals/:id/finish",
    handler: (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const body = ctx.body;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return badRequest("请求体必须是 JSON 对象");
      }
      const raw = body as Record<string, unknown>;
      const outcome = model.finishProposal(ctx.db, id, {
        ok: raw.ok === true,
        summary: typeof raw.summary === "string" ? raw.summary.slice(0, 4000) : "",
      });
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: outcome.proposal };
    },
  },
  {
    // 缓冲期内撤销批准（设备签名 reject，绑定同一提议）
    method: "POST",
    path: "/api/proposals/:id/revoke",
    handler: async (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const body = ctx.body;
      const approval =
        typeof body === "object" && body !== null && !Array.isArray(body) && "approval" in (body as Record<string, unknown>)
          ? (body as Record<string, unknown>).approval
          : body;
      const outcome = await model.revokeProposal(ctx.db, id, approval);
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: outcome.proposal };
    },
  },
  {
    method: "POST",
    path: "/api/proposals/:id/decide",
    handler: async (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("id 必须是正整数");
      const body = ctx.body;
      const approval =
        typeof body === "object" && body !== null && !Array.isArray(body) && "approval" in (body as Record<string, unknown>)
          ? (body as Record<string, unknown>).approval
          : body;
      const outcome = await model.decideProposal(ctx.db, id, approval);
      if (!outcome.ok) {
        return {
          status: outcome.status,
          body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
        };
      }
      return { body: outcome.proposal };
    },
  },
];
