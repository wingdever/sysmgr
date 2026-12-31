import { readFileSync } from "node:fs";
import { config } from "../../core/config.ts";
import type { Proposal } from "./types.ts";

/** 构造交给 CodeBuddy 执行者的任务提示词：只描述已授权的这一条提议与执行边界。 */
export function buildExecutorPrompt(proposal: Proposal): string {
  const cli = `node ${config.projectRoot}/src/cli.ts`;
  return [
    "你是 sysmgr 提议的执行者。用户已用设备签名批准下面这条提议，请按授权范围执行并报告结果。",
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
    `2. 调用 \`${cli} proposals run ${proposal.id}\` 执行已批准动作（需要 root 的步骤由 sysmgr 特权助手验签后完成），并查看输出是否成功。`,
    `3. 需要收尾时（如确认服务恢复、重启失败单元），只能用 \`${cli} auto --action <动作> --args '<json>'\` 中 tier=auto 的低风险动作。`,
    `4. 发现前置条件不满足、不应执行时，调用 \`${cli} proposals finish ${proposal.id} --fail --summary '<原因>'\` 结束提议，不要强行执行。`,
    "5. 不要执行未授权的高风险操作，不要修改提议内容或重新签名；其它问题写进报告，由用户另提提议。",
    "6. 最后给出简明执行报告：做了什么、结果如何、遗留事项。",
  ].join("\n");
}

export type DispatchOutcome =
  | { ok: true; assignmentId: string }
  | { ok: false; error: string };

/** 把已批准的提议移交给 CodeBuddy（codebuddy-service 的 assignments 接口）。 */
export async function dispatchToCodebuddy(proposal: Proposal): Promise<DispatchOutcome> {
  let token: string;
  try {
    token = readFileSync(config.codebuddyTokenFile, "utf8").trim();
  } catch (error) {
    return { ok: false, error: `无法读取 codebuddy-service 令牌：${(error as Error).message}` };
  }
  const assignmentId = `sysmgr-proposal-${proposal.id}-${Date.now()}`;
  try {
    const res = await fetch(`${config.codebuddyUrl.replace(/\/$/, "")}/assignments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        assignmentId,
        prompt: buildExecutorPrompt(proposal),
        workspace_id: config.executorWorkspaceId,
        instance: config.executorInstance,
      }),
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
