import { isIP } from "node:net";
import { config } from "../../core/config.ts";
import { isValidUnitName } from "../../core/exec.ts";
import {
  CAPTURE_PROTOCOLS,
  policyFromArgs,
  readCapturePolicy,
  validateCaptureRequest,
  type CaptureProto,
} from "../network/capture-policy.ts";
import { credentialTargets } from "../security/targets.ts";

/**
 * 动作清单：每个可经特权助手执行的动作的静态风险分级与参数约束。
 *
 * - tier = "auto"     低风险、收窄型动作：可在护栏约束下直接执行；
 * - tier = "approval" 高风险动作：必须带设备批准签名（提议决定）才能执行。
 *
 * 分级与参数校验是静态的，不信任调用方，也不由 agent 自行申报。
 * 详见 docs/server-security.md。
 */

export type RiskTier = "auto" | "approval";

/**
 * 提议被批准后由谁执行：
 * - helper：sysmgr 的 root 特权助手直接执行一个白名单动作（简单、原子）；
 * - codebuddy：移交给 CodeBuddy agent 执行（复杂操作，如软件升级与后续校验）。
 */
export type Executor = "helper" | "codebuddy";

export interface ActionDef {
  id: string;
  tier: RiskTier;
  description: string;
  /** 参数表：字段名 → 类型。只接受这里声明的字段。 */
  args: Record<string, "string" | "number">;
  /** 可省略的参数名（不在 args 里的视为必填）。 */
  optionalArgs?: readonly string[];
  /** 与该动作直接相关的事实 kind（提议的 facts 只能引用这些）。 */
  factKinds: readonly string[];
  /** 批准后的执行者。 */
  executor: Executor;
}

const SERVICE_FACT_KINDS = ["network.listener", "security.failedUnit"] as const;

export const ACTIONS: readonly ActionDef[] = [
  // systemd 用户/系统单元：重启与清理失败属低风险；启停/禁用/改配置风格操作需批准
  { id: "services.restart", tier: "auto", executor: "helper", description: "重启服务单元", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },
  { id: "services.reset-failed", tier: "auto", executor: "helper", description: "重置失败单元的失败状态", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },
  { id: "services.start", tier: "approval", executor: "helper", description: "启动 systemd 单元", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },
  { id: "services.stop", tier: "approval", executor: "helper", description: "停止 systemd 单元", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },
  { id: "services.enable", tier: "approval", executor: "helper", description: "启用 systemd 单元开机自启", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },
  { id: "services.disable", tier: "approval", executor: "helper", description: "禁用 systemd 单元开机自启", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },
  { id: "services.reload", tier: "approval", executor: "helper", description: "重载 systemd 单元配置", args: { unit: "string", scope: "string" }, optionalArgs: ["scope"], factKinds: SERVICE_FACT_KINDS },

  // 凭据文件权限收紧（只收紧、且限于白名单凭据路径）
  {
    id: "security.tightenPermissions",
    tier: "auto",
    executor: "helper",
    description: "收紧凭据/密钥路径权限（chmod go-rwx，仅白名单路径）",
    args: { path: "string" },
    factKinds: ["security.credential"],
  },

  // 封禁 / 解封单个源 IP（仅限单个 IP，不接受网段）
  { id: "network.blockIp", tier: "auto", executor: "helper", description: "封禁单个源 IP（iptables/ip6tables 插入 DROP）", args: { ip: "string" }, factKinds: ["security.loginFailure"] },
  { id: "network.unblockIp", tier: "auto", executor: "helper", description: "解封单个源 IP（移除对应 DROP 规则）", args: { ip: "string" }, factKinds: ["security.loginFailure"] },

  // 刷新软件包索引（低风险：只是刷新索引，不改装任何包；供 apt.upgrade 前置使用）
  {
    id: "apt.update",
    tier: "auto",
    executor: "helper",
    description: "刷新软件包索引（apt-get update）",
    args: {},
    factKinds: ["security.updates"],
  },

  // 按规则抓取流量并存为 pcap：在抓包策略允许的范围内属于普通操作（auto）；
  // 扩大可抓内容（改策略）才是需要设备签名批准的高风险动作。
  {
    id: "network.startCapture",
    tier: "auto",
    executor: "helper",
    description: "在抓包策略允许范围内按规则抓取流量并存为 pcap（限时长/包数）",
    args: { id: "string", iface: "string", proto: "string", host: "string", port: "number", durationSec: "number", maxPackets: "number" },
    optionalArgs: ["host", "port", "maxPackets"],
    factKinds: ["network.listener", "security.loginFailure"],
  },
  {
    id: "network.stopCapture",
    tier: "auto",
    executor: "helper",
    description: "停止正在进行的抓包",
    args: { id: "string" },
    factKinds: ["network.listener", "security.loginFailure"],
  },
  {
    id: "network.setCapturePolicy",
    tier: "approval",
    executor: "helper",
    description: "修改抓包策略（可抓的接口/端口/主机/时长/包数/截断长度；扩大抓包范围需设备签名批准）",
    args: {
      interfaces: "string",
      ports: "string",
      hosts: "string",
      maxDurationSec: "number",
      maxPacketsCap: "number",
      snaplen: "number",
    },
    optionalArgs: ["hosts", "snaplen"],
    factKinds: ["network.listener", "security.loginFailure"],
  },

  // 软件更新（高风险且复杂：授权后移交 CodeBuddy agent 执行，含升级、校验与必要时收尾）
  {
    id: "apt.upgrade",
    tier: "approval",
    executor: "codebuddy",
    description: "升级待更新软件包（授权后移交 CodeBuddy 执行）",
    args: {},
    factKinds: ["security.updates"],
  },
];

export type ProposalFactsValidation = { ok: true; facts: unknown[] } | { ok: false; error: string };

/**
 * 提议的原子性约束：一条提议只建议一个原子动作，
 * facts 只允许引用与该动作直接相关的事实 kind，避免把多个问题混进同一条提议。
 */
export function validateProposalFacts(action: string, facts: unknown): ProposalFactsValidation {
  const def = getAction(action);
  if (!def) return { ok: false, error: `未登记的动作：${action}` };
  if (!Array.isArray(facts)) return { ok: false, error: "facts 必须是数组" };
  if (facts.length > 20) return { ok: false, error: "facts 过多（≤20 条）" };
  const allowed = def.factKinds;
  for (const fact of facts) {
    if (typeof fact !== "object" || fact === null || Array.isArray(fact)) {
      return { ok: false, error: "facts 的每一项必须是带 kind 的事实对象" };
    }
    const kind = (fact as Record<string, unknown>).kind;
    if (typeof kind !== "string" || !kind) {
      return { ok: false, error: "facts 的每一项必须带 kind 字段" };
    }
    if (!allowed.includes(kind)) {
      return {
        ok: false,
        error: `提议只建议一个原子操作：${action} 的 facts 只能引用 ${allowed.join(" / ")}，不接受 ${kind}`,
      };
    }
  }
  return { ok: true, facts };
}

/** 只列出 approval 级动作清单（供候选与提示）。 */
export function approvalActions(): readonly ActionDef[] {
  return ACTIONS.filter((action) => action.tier === "approval");
}

export function getAction(id: string): ActionDef | undefined {
  return ACTIONS.find((action) => action.id === id);
}

/** 该动作是否必须带设备批准签名。未登记的动作按"需要批准"处理（默认拒绝）。 */
export function requiresApproval(action: string): boolean {
  const def = getAction(action);
  return def ? def.tier === "approval" : true;
}

export type ArgsValidation =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; error: string };

/** 校验动作参数：动作必须登记；只接受声明的字段且做语义检查。 */
export function validateActionArgs(action: string, rawArgs: unknown): ArgsValidation {
  const def = getAction(action);
  if (!def) return { ok: false, error: `未登记的动作：${action}` };
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
    return { ok: false, error: "args 必须是 JSON 对象" };
  }
  const args = rawArgs as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (!(key in def.args)) return { ok: false, error: `动作 ${action} 不接受参数 ${key}` };
  }
  const out: Record<string, unknown> = {};
  const isServiceAction = action.startsWith("services.");
  if (isServiceAction) {
    const scope = args.scope;
    if (scope !== undefined) {
      if (scope !== "system" && scope !== "root-user") {
        return { ok: false, error: `scope 必须是 system / root-user 之一` };
      }
      const approvalVerbs = ["services.start", "services.stop", "services.enable", "services.disable", "services.reload"];
      if (scope === "root-user" && !approvalVerbs.includes(action)) {
        return { ok: false, error: "scope=root-user 仅允许 approval 级动作（start/stop/enable/disable/reload）" };
      }
    }
  }
  const optional = new Set(def.optionalArgs ?? []);
  for (const [key, type] of Object.entries(def.args)) {
    const value = args[key];
    if (value === undefined) {
      if (optional.has(key)) continue;
      if (key === "unit" && isServiceAction) {
        return { ok: false, error: "非法单元名：缺少 unit 参数" };
      }
      return { ok: false, error: `缺少参数 ${key}` };
    }
    if (type === "number") {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        return { ok: false, error: `参数 ${key} 必须是整数` };
      }
    } else if (typeof value !== "string" || !value) {
      if (key === "unit" && isServiceAction) {
        return { ok: false, error: "非法单元名：unit 必须是非空字符串" };
      }
      return { ok: false, error: `参数 ${key} 必须是非空字符串` };
    }
    out[key] = value;
  }
  return validateSemantics(action, out);
}

function validateSemantics(action: string, args: Record<string, unknown>): ArgsValidation {
  if (action.startsWith("services.")) {
    const unit = args.unit as string;
    if (!isValidUnitName(unit)) return { ok: false, error: `非法单元名：${unit}` };
    return { ok: true, args };
  }
  if (action === "security.tightenPermissions") {
    const path = args.path as string;
    const allowed = credentialTargets(config.ownerHome).some((target) => target.path === path);
    if (!allowed) return { ok: false, error: `路径不在凭据白名单内：${path}` };
    return { ok: true, args };
  }
  if (action === "network.setCapturePolicy") {
    const parsed = policyFromArgs(args);
    if (typeof parsed === "string") return { ok: false, error: parsed };
    return { ok: true, args };
  }
  if (action === "network.startCapture" || action === "network.stopCapture") {
    const id = args.id as string;
    if (!/^[a-z0-9][a-z0-9-]{5,63}$/.test(id)) return { ok: false, error: `非法抓包 id：${id}` };
    if (action === "network.stopCapture") return { ok: true, args };
    const iface = args.iface as string;
    if (!/^[A-Za-z0-9_.:-]{1,32}$/.test(iface)) return { ok: false, error: `非法接口名：${iface}` };
    const proto = args.proto as string;
    if (!(CAPTURE_PROTOCOLS as readonly string[]).includes(proto)) {
      return { ok: false, error: `proto 必须是 ${CAPTURE_PROTOCOLS.join(" / ")} 之一` };
    }
    const host = args.host as string | undefined;
    if (host !== undefined && isIP(host) === 0) return { ok: false, error: `非法主机地址：${host}` };
    const port = args.port as number | undefined;
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      return { ok: false, error: "port 必须是 1..65535 的整数" };
    }
    const duration = args.durationSec as number;
    if (!Number.isInteger(duration) || duration < 1 || duration > 900) {
      return { ok: false, error: "durationSec 必须是 1..900 的整数" };
    }
    const maxPackets = args.maxPackets as number | undefined;
    if (maxPackets !== undefined && (!Number.isInteger(maxPackets) || maxPackets < 1 || maxPackets > 200000)) {
      return { ok: false, error: "maxPackets 必须是 1..200000 的整数" };
    }
    const policy = readCapturePolicy(config.captureDir);
    const policyError = validateCaptureRequest(
      {
        iface,
        proto: proto as CaptureProto,
        host,
        port,
        durationSec: duration,
        maxPackets,
      },
      policy,
    );
    if (policyError) return { ok: false, error: policyError };
    return { ok: true, args };
  }
  if (action === "network.blockIp" || action === "network.unblockIp") {
    const ip = args.ip as string;
    if (isIP(ip) === 0) return { ok: false, error: `非法 IP：${ip}` };
    const lower = ip.toLowerCase();
    if (lower === "127.0.0.1" || lower === "::1" || lower.startsWith("127.")) {
      return { ok: false, error: "不允许封禁回环地址" };
    }
    return { ok: true, args };
  }
  return { ok: true, args };
}
