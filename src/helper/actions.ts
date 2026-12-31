import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { verifyApproval } from "../core/approval.ts";
import { config } from "../core/config.ts";
import { isIP } from "node:net";
import {
  getAction,
  requiresApproval,
  validateActionArgs,
} from "../modules/proposals/catalog.ts";
import { SERVICE_VERBS, buildUnitCommand, type PreparedCommand } from "../modules/services/control.ts";
import { internalActionIds } from "./captures.ts";

/**
 * 特权助手的**动作白名单**（唯一可信的白名单来源）。
 *
 * 设计要点（见 docs/security.md §3、docs/server-security.md）：
 * - 调用方（Web 服务）不可信：**绝不**接受命令字符串，只接受 `{action, args}`；
 * - 每个动作自己校验参数并构造 **argv 数组**（不经过 shell）；
 * - 动作的风险分级与参数约束来自 `modules/proposals/catalog.ts`；
 * - 高风险动作（tier = approval）在启用批准校验时，必须携带有效的设备批准签名
 *   （见 agent-specs `docs/v2/identity/approval.md`），并在助手内完成验签与单次使用记录；
 *   未在此登记的动作一律拒绝。
 *
 * argv 的构造复用 `modules/services/control.ts`（与 user 范围同一来源），
 * 因此助手这边不重复实现 systemd 语义——它只负责"白名单 + 串行化 + 执行"。
 *
 * 与模块声明的对应关系：这些 action id 同时出现在对应模块的
 * `Module.actions` 里（供前端与文档展示）；`tests/services.test.ts` 会断言两边一致，
 * 防止"助手实现了但没声明"或"声明了但助手不认识"。
 */

export type ActionBuilder = (args: Record<string, unknown>) => PreparedCommand | string;

const isSafePath = (value: string): boolean => value.startsWith("/") && !value.includes("\0");

/** 动作 id → 构造函数。key 即 `ActionSpec.id`；system 范围一律走助手。 */
export const HELPER_ACTIONS: Record<string, ActionBuilder> = {
  ...Object.fromEntries(
    SERVICE_VERBS.map((verb): [string, ActionBuilder] => [
      `services.${verb}`,
      (args) => {
        const rawScope = args.scope;
        if (rawScope !== undefined && rawScope !== "system" && rawScope !== "root-user") {
          return `非法 scope：${String(rawScope)}`;
        }
        return buildUnitCommand(
          rawScope === "root-user" ? "root-user" : "system",
          verb,
          typeof args.unit === "string" ? args.unit : "",
        );
      },
    ]),
  ),
  // 凭据权限只收紧：chmod go-rwx（路径已由 catalog 限定在凭据白名单内）
  "security.tightenPermissions": (args) => {
    const path = typeof args.path === "string" ? args.path : "";
    if (!isSafePath(path)) return "非法路径";
    return { bin: config.chmod, argv: ["go-rwx", path], timeoutMs: 10_000 };
  },
  // 封禁 / 解封单个源 IP（IPv4 → iptables，IPv6 → ip6tables）
  "network.blockIp": (args) => buildBlockIp("block", args),
  "network.unblockIp": (args) => buildBlockIp("unblock", args),
  // 刷新软件包索引（低风险自动动作）
  "apt.update": () => ({ bin: config.aptGet, argv: ["update"], timeoutMs: 300_000 }),
  // 升级待更新软件包（高风险，approval 级：需设备批准签名）
  "apt.upgrade": () => ({
    bin: config.aptGet,
    argv: [
      "-y",
      "-o",
      "Dpkg::Options::=--force-confdef",
      "-o",
      "Dpkg::Options::=--force-confold",
      "upgrade",
    ],
    timeoutMs: 1_800_000,
  }),

  // 以下为只读事实类动作：固定 argv、无参数、无副作用（仅 root 可读的安全事实）
  "network.ssListening": fixedRead(config.ss, ["-tulpnH"], 15_000),
  "network.ssTraffic": fixedRead(config.ss, ["-tuanpiH"], 15_000),
  "network.ufwStatus": fixedRead(config.ufw, ["status", "verbose"], 15_000),
  "network.nftRuleset": fixedRead(config.nft, ["list", "ruleset"], 15_000),
  "security.sshdEffective": fixedRead(config.sshd, ["-T"], 15_000),
  "security.authLog": fixedRead(
    config.journalctl,
    ["-u", "ssh", "-n", "300", "--no-pager", "-o", "short-iso"],
    15_000,
  ),
};

/** 只读事实类动作：固定 argv、无参数、无副作用。 */
function fixedRead(bin: string, argv: readonly string[], timeoutMs = 20_000): ActionBuilder {
  return () => ({ bin, argv: [...argv], timeoutMs });
}

/** 内部动作（非子进程、由助手进程内执行，如抓包的后台启停）。 */
export interface InternalCommand {
  internal: true;
  action: string;
  args: Record<string, unknown>;
}

export type Prepared = PreparedCommand | InternalCommand;

function buildBlockIp(kind: "block" | "unblock", args: Record<string, unknown>): PreparedCommand | string {
  const ip = typeof args.ip === "string" ? args.ip : "";
  const family = isIP(ip);
  if (family === 0) return `非法 IP：${ip}`;
  const bin = family === 6 ? config.ip6tables : config.iptables;
  const verb = kind === "block" ? "-I" : "-D";
  const argv = kind === "block" ? [verb, "INPUT", "1", "-s", ip, "-j", "DROP"] : [verb, "INPUT", "-s", ip, "-j", "DROP"];
  return { bin, argv, timeoutMs: 10_000 };
}

/** 动作 id → 动作定义（分级 / 描述 / 参数）。 */
export function actionDef(id: string) {
  return getAction(id);
}

/** 助手认识的全部动作 id。 */
export function actionIds(): string[] {
  return [...new Set([...Object.keys(HELPER_ACTIONS), ...internalActionIds()])].sort();
}

export interface AgentRequest {
  action: string;
  args?: Record<string, unknown>;
  /** 设备批准签名（高风险动作在启用批准校验时必填）。 */
  approval?: unknown;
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
  const request: AgentRequest = { action: raw.action, args: (args as Record<string, unknown> | undefined) ?? {} };
  if (raw.approval !== undefined) request.approval = raw.approval;
  return request;
}

export interface PrepareOptions {
  /** 是否对 tier=approval 的动作强制要求设备批准签名（默认取环境变量 SYSMGR_APPROVAL_ENFORCE=1）。 */
  enforceApproval?: boolean;
  authorizedKeysPath?: string;
  ledgerPath?: string;
  now?: number;
}

function ledgerHas(path: string, proposalId: number): boolean {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .some((line) => line.trim().split("\t")[0] === String(proposalId));
  } catch {
    return false;
  }
}

function ledgerAppend(
  path: string,
  proposalId: number,
  signature: string,
  action: string,
  now: number,
): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
  const sigHash = createHash("sha256").update(signature).digest("hex");
  appendFileSync(path, `${proposalId}\t${sigHash}\t${action}\t${now}\n`, { mode: 0o600 });
}

/**
 * 校验并准备一条命令。**这是助手的信任边界**：任何输入都从这里过。
 * 返回错误字符串（拒绝执行，形如 `approval_expired: …`）或可直接交给 `execFile` 的命令。
 */
export function prepare(request: AgentRequest, opts: PrepareOptions = {}): Prepared | string {
  const isInternal = internalActionIds().includes(request.action);
  const builder = HELPER_ACTIONS[request.action];
  if (!builder && !isInternal) return `未知动作：${request.action}（不在白名单内）`;

  // 动作清单里的可执行动作（申报/提议类）必须通过参数校验；只读事实动作无参数
  const def = getAction(request.action);
  let args: Record<string, unknown> = request.args ?? {};
  if (def) {
    const validated = validateActionArgs(request.action, args);
    if (!validated.ok) return validated.error;
    args = validated.args;
  } else if (isInternal) {
    return `内部动作未在动作清单登记：${request.action}`;
  }

  const enforce =
    opts.enforceApproval ?? process.env.SYSMGR_APPROVAL_ENFORCE === "1";
  if (def && requiresApproval(request.action) && enforce) {
    if (request.approval === undefined) {
      return "approval_required: 该动作需要设备批准签名";
    }
    const keysPath = opts.authorizedKeysPath ?? config.authorizedKeys;
    let authorizedKeysText: string;
    try {
      authorizedKeysText = readFileSync(keysPath, "utf8");
    } catch {
      return "approval_invalid: 无法读取设备授权公钥表";
    }
    const now = opts.now ?? Date.now();
    const result = verifyApproval({
      approval: request.approval,
      action: request.action,
      args,
      authorizedKeysText,
      now,
    });
    if (!result.ok) return `${result.code}: ${result.message}`;
    if (result.approval.choice !== "approve") {
      return "approval_invalid: 批准选择不是 approve";
    }
    const ledgerPath = opts.ledgerPath ?? config.approvalLedger;
    if (ledgerHas(ledgerPath, result.approval.proposalId)) {
      return "approval_replay: 该提议的批准已被使用过";
    }
    ledgerAppend(ledgerPath, result.approval.proposalId, result.approval.signature, request.action, now);
  }

  if (isInternal) return { internal: true, action: request.action, args };
  return builder!(args);
}

/** 为测试与诊断导出：未知动作 / 违规参数同样被拒。 */
export function isKnownHelperAction(action: string): boolean {
  return action in HELPER_ACTIONS || internalActionIds().includes(action);
}
