import { config } from "../core/config.ts";
import { SERVICE_VERBS, buildUnitCommand, type PreparedCommand } from "../modules/services/control.ts";

/**
 * 特权助手的**动作白名单**（唯一可信的白名单来源）。
 *
 * 设计要点（见 docs/security.md §3、docs/services.md）：
 * - 调用方（Web 服务）不可信：**绝不**接受命令字符串，只接受 `{action, args}`；
 * - 每个动作自己校验参数并构造 **argv 数组**（不经过 shell）；
 * - 未在此登记的动作一律拒绝。
 *
 * argv 的构造复用 `modules/services/control.ts`（与 user 范围同一来源），
 * 因此助手这边不重复实现 systemd 语义——它只负责"白名单 + 串行化 + 执行"。
 *
 * 与模块声明的对应关系：这些 action id 同时出现在 services 模块的
 * `Module.actions` 里（供前端与文档展示）；`tests/services.test.ts` 会断言两边一致，
 * 防止"助手实现了但没声明"或"声明了但助手不认识"。
 */

export type ActionBuilder = (args: Record<string, unknown>) => PreparedCommand | string;

/** 只读事实类动作：固定 argv、无参数、无副作用（用于读取仅 root 可读的安全事实）。 */
function fixedRead(bin: string, argv: readonly string[], timeoutMs = 20_000): ActionBuilder {
  return () => ({ bin, argv: [...argv], timeoutMs });
}

/** 动作 id → 构造函数。key 即 `ActionSpec.id`；system 范围一律走助手。 */
export const HELPER_ACTIONS: Record<string, ActionBuilder> = {
  ...Object.fromEntries(
    SERVICE_VERBS.map((verb): [string, ActionBuilder] => [
      `services.${verb}`,
      (args) => buildUnitCommand("system", verb, typeof args.unit === "string" ? args.unit : ""),
    ]),
  ),
  // 网络事实（只读）：root 名下套接字的进程归属、防火墙状态与规则
  "network.ssListening": fixedRead(config.ss, ["-tulpnH"], 15_000),
  "network.ufwStatus": fixedRead(config.ufw, ["status", "verbose"], 15_000),
  "network.nftRuleset": fixedRead(config.nft, ["list", "ruleset"], 15_000),
  // 安全事实（只读）：sshd 生效配置、SSH 登录日志摘要
  "security.sshdEffective": fixedRead(config.sshd, ["-T"], 15_000),
  "security.authLog": fixedRead(
    config.journalctl,
    ["-u", "ssh", "-n", "300", "--no-pager", "-o", "short-iso"],
    15_000,
  ),
};

/** 助手认识的全部动作 id。 */
export function actionIds(): string[] {
  return Object.keys(HELPER_ACTIONS).sort();
}

export interface AgentRequest {
  action: string;
  args?: Record<string, unknown>;
}

/** 解析一行请求文本；返回错误字符串或结构化请求。 */
export function parseAgentRequest(text: string): AgentRequest | string {
  const trimmed = text.trim();
  if (!trimmed) return "空请求";
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return "请求不是合法 JSON";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "请求必须是 JSON 对象";
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.action !== "string" || !raw.action) return "缺少 action";
  const args = raw.args;
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    return "args 必须是 JSON 对象";
  }
  return { action: raw.action, args: (args as Record<string, unknown> | undefined) ?? {} };
}

/**
 * 校验并准备一条命令。**这是助手的信任边界**：任何输入都从这里过。
 * 返回错误字符串（拒绝执行）或可直接交给 `execFile` 的命令。
 */
export function prepare(request: AgentRequest): PreparedCommand | string {
  const builder = HELPER_ACTIONS[request.action];
  if (!builder) return `未知动作：${request.action}（不在白名单内）`;
  return builder(request.args ?? {});
}
