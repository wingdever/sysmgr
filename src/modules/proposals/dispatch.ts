import { readFileSync } from "node:fs";
import { config } from "../../core/config.ts";
import type { Proposal } from "./types.ts";

/** 构造交给 CodeBuddy 执行者的任务提示词：只描述已授权的这一条提议与执行边界。 */
export function buildExecutorPrompt(proposal: Proposal, opts: { resumed?: boolean; resumeCount?: number } = {}): string {
  const cli = `node ${config.projectRoot}/src/cli.ts`;
  return [
    "你是 sysmgr 提议的执行者。用户已用设备签名批准下面这条提议，请按授权范围执行并报告结果。",
    opts.resumed
      ? `注意：这次是恢复执行（此前执行被用户打断，第 ${opts.resumeCount ?? 1} 次恢复）。请先检查当前现场与上次进度，再继续未完成的步骤；不要重复已完成且不可重复的动作。`
      : "",
    "",
    `提议 #${proposal.id}`,
    `动作: ${proposal.action}`,
    `参数: ${JSON.stringify(proposal.args)}`,
    proposal.analysis ? `依据与影响: ${proposal.analysis}` : "",
    proposal.rollback ? `回滚方式: ${proposal.rollback}` : "",
    proposal.facts.length ? `引用事实: ${JSON.stringify(proposal.facts)}` : "",
    "",
    "执行要求：",
    proposal.action === "apt.upgrade"
      ? `1. 先运行 \`${cli} auto --action apt.update --args '{}'\` 刷新软件包索引（低风险自动动作），再继续下一步。`
      : "(无额外前置步骤)",
    `2. 调用 \`${cli} proposals run ${proposal.id}\` 启动已批准动作（需要 root 的步骤由 sysmgr 特权助手验签后在后台执行，命令会立即返回 accepted，不要重复 run）。`,
    `3. 之后用 \`${cli} proposals progress ${proposal.id}\` 查看执行结果：status 变为 executed / failed 后汇总报告；若仍为 approved 说明动作还在后台执行，可稍后再查，不要自己另跑升级命令。`,
    `4. 需要收尾时（如确认服务恢复、重启失败单元），只能用 \`${cli} auto --action <动作> --args '<json>'\` 中 tier=auto 的低风险动作。`,
    `5. 发现前置条件不满足、不应执行时，调用 \`${cli} proposals finish ${proposal.id} --fail --summary '<原因>'\` 结束提议，不要强行执行。`,
    "6. 不要执行未授权的高风险操作，不要修改提议内容或重新签名；其它问题写进报告，由用户另提提议。",
    "7. 最后给出简明执行报告：做了什么、结果如何、遗留事项。",
  ].join("\n");
}

export type DispatchOutcome =
  | { ok: true; assignmentId: string }
  | { ok: false; error: string };

function readCodebuddyToken(): string | null {
  try {
    return readFileSync(config.codebuddyTokenFile, "utf8").trim();
  } catch {
    return null;
  }
}

function codebuddyBase(): string {
  return config.codebuddyUrl.replace(/\/$/, "");
}

/** 向 codebuddy-service 派发一个普通 Assignment（供资源热点审计等复用）。 */
export async function sendAssignment(input: {
  assignmentId: string;
  prompt: string;
  workspaceId?: number;
  instance?: number;
}): Promise<DispatchOutcome> {
  const token = readCodebuddyToken();
  if (!token) return { ok: false, error: "无法读取 codebuddy-service 令牌" };
  try {
    const res = await fetch(`${codebuddyBase()}/assignments`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        assignmentId: input.assignmentId,
        prompt: input.prompt,
        workspace_id: input.workspaceId ?? config.executorWorkspaceId,
        instance: input.instance ?? config.executorInstance,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, error: `派工失败（HTTP ${res.status}）：${text.slice(0, 300)}` };
    return { ok: true, assignmentId: input.assignmentId };
  } catch (error) {
    return { ok: false, error: `派工异常：${(error as Error).message}` };
  }
}

/** 把已批准的提议移交给 CodeBuddy（codebuddy-service 的 assignments 接口）。 */
export async function dispatchToCodebuddy(
  proposal: Proposal,
  opts: { resumeSessionId?: string | null } = {},
): Promise<DispatchOutcome> {
  const token = readCodebuddyToken();
  if (!token) return { ok: false, error: "无法读取 codebuddy-service 令牌" };
  const assignmentId = `sysmgr-proposal-${proposal.id}-${Date.now()}`;
  const body: Record<string, unknown> = {
    assignmentId,
    prompt: buildExecutorPrompt(proposal, {
      resumed: Boolean(opts.resumeSessionId),
      resumeCount: proposal.resumeCount + 1,
    }),
    workspace_id: config.executorWorkspaceId,
    instance: config.executorInstance,
  };
  if (opts.resumeSessionId) body.resumeSessionId = opts.resumeSessionId;
  try {
    const res = await fetch(`${codebuddyBase()}/assignments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, error: `派工失败（HTTP ${res.status}）：${text.slice(0, 300)}` };
    }
    return { ok: true, assignmentId };
  } catch (error) {
    return { ok: false, error: `派工异常：${(error as Error).message}` };
  }
}

export interface ExecutorProgressOutcome {
  ok: boolean;
  active?: boolean;
  progress?: unknown;
  report?: unknown;
  error?: string;
}

/** 向 codebuddy-service 请求某次移交（assignment）的进度快照。 */
export async function fetchExecutorProgress(assignmentId: string): Promise<ExecutorProgressOutcome> {
  const token = readCodebuddyToken();
  if (!token) return { ok: false, error: "无法读取 codebuddy-service 令牌" };
  try {
    const res = await fetch(`${codebuddyBase()}/assignments/${encodeURIComponent(assignmentId)}/progress`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: `获取进度失败（HTTP ${res.status}）` };
    return {
      ok: true,
      active: data.active === true,
      progress: data.progress ?? null,
      report: data.report ?? null,
    };
  } catch (error) {
    return { ok: false, error: `获取进度异常：${(error as Error).message}` };
  }
}

/** 打断（取消）执行者正在跑的 assignment。 */
export async function cancelExecutorAssignment(
  assignmentId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = readCodebuddyToken();
  if (!token) return { ok: false, error: "无法读取 codebuddy-service 令牌" };
  try {
    const res = await fetch(`${codebuddyBase()}/assignments/${encodeURIComponent(assignmentId)}/cancel`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        error: `打断失败（HTTP ${res.status}）：${String(data.error ?? "").slice(0, 200)}`,
      };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `打断异常：${(error as Error).message}` };
  }
}
