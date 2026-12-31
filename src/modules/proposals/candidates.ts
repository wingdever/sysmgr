import type { DatabaseSync } from "node:sqlite";
import * as networkModel from "../network/model.ts";
import * as securityModel from "../security/model.ts";
import { getAction } from "./catalog.ts";

/**
 * 确定性候选：由 sysmgr 的事实直接算出的「值得关注 / 值得提议」的条目。
 *
 * 候选不是最终提议：它只给出规则、事实引用与可建议的动作；codebuddy 等
 * 消费方负责归因、优先级、替代方案，并决定是否提交正式提议。
 */

export type Severity = "high" | "medium" | "low";

export interface CandidateAction {
  action: string;
  args: Record<string, unknown>;
  tier: "auto" | "approval";
  note?: string;
}

export interface Candidate {
  rule: string;
  severity: Severity;
  title: string;
  facts: unknown[];
  suggestedAction?: CandidateAction;
  note?: string;
}

export interface CandidateFacts {
  listeners?: Awaited<ReturnType<typeof networkModel.listListeners>>;
  credentials?: Awaited<ReturnType<typeof securityModel.credentialsFacts>>;
  sshd?: Awaited<ReturnType<typeof securityModel.sshdFacts>>;
  updates?: Awaited<ReturnType<typeof securityModel.updatesFacts>>;
  services?: Awaited<ReturnType<typeof securityModel.servicesFacts>>;
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

function suggested(action: string, args: Record<string, unknown>, note?: string): CandidateAction | undefined {
  const def = getAction(action);
  if (!def) return undefined;
  return { action, args, tier: def.tier, ...(note ? { note } : {}) };
}

/** 纯函数：由事实快照算出确定性候选（便于单测）。 */
export function candidatesFromFacts(facts: CandidateFacts): Candidate[] {
  const out: Candidate[] = [];

  // 1) 公网监听未放行（同一 protocol/port 去重）
  const seen = new Set<string>();
  for (const entry of facts.listeners?.unlisted ?? []) {
    if (entry.allowlisted) continue;
    const key = `${entry.protocol}/${entry.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      rule: "listener-not-allowlisted",
      severity: "medium",
      title: `公网监听未放行：${key}`,
      facts: [
        {
          kind: "network.listener",
          target: key,
          address: entry.address,
          processes: entry.processes.map((proc) => proc.name),
        },
      ],
      note: "不在放行登记：确认无用后收口（停用服务或改回环监听），确属有意则登记放行。",
    });
  }

  // 2) 凭据路径权限过宽
  for (const item of facts.credentials?.items ?? []) {
    if (item.ok !== false) continue;
    out.push({
      rule: "credential-permissions",
      severity: "medium",
      title: `凭据路径权限过宽：${item.label}`,
      facts: [
        {
          kind: "security.credential",
          path: item.path,
          mode: item.mode,
          expectedMode: item.expectedMode,
          owner: item.owner,
        },
      ],
      suggestedAction: suggested("security.tightenPermissions", { path: item.path }),
    });
  }

  // 2b) systemd user unit 含明文密钥类环境变量
  for (const unit of facts.credentials?.unitsWithPlainEnv ?? []) {
    out.push({
      rule: "unit-plain-env",
      severity: "medium",
      title: `unit 文件含明文密钥类环境变量：${unit.file}`,
      facts: [{ kind: "security.unit", file: unit.file, keys: unit.keys }],
      note: "凭据值写在了 unit 的 Environment= 里；建议迁到 0600 的 EnvironmentFile 或专用的密钥文件。",
    });
  }

  // 3) sshd 弱配置
  const sshd = facts.sshd;
  if (sshd && sshd.config) {
    const cfg = sshd.config;
    if (cfg["permitrootlogin"] === "yes") {
      out.push({
        rule: "sshd-config",
        severity: "high",
        title: "sshd 允许 root 直接登录",
        facts: [{ kind: "security.sshd", key: "permitrootlogin", value: "yes", source: sshd.source }],
        note: "建议改为 prohibit-password 或 no；当前动作清单尚无 sshd 配置执行器。",
      });
    }
    if (cfg["passwordauthentication"] === "yes") {
      out.push({
        rule: "sshd-config",
        severity: "medium",
        title: "sshd 允许密码登录",
        facts: [{ kind: "security.sshd", key: "passwordauthentication", value: "yes", source: sshd.source }],
        note: "如无需要建议禁用密码登录；当前动作清单尚无 sshd 配置执行器。",
      });
    }
    if (cfg["permitemptypasswords"] === "yes") {
      out.push({
        rule: "sshd-config",
        severity: "high",
        title: "sshd 允许空密码",
        facts: [{ kind: "security.sshd", key: "permitemptypasswords", value: "yes", source: sshd.source }],
        note: "高风险配置，建议立即人工核查。",
      });
    }
  }

  // 4) 安全更新积压
  const updates = facts.updates;
  if (updates?.available && updates.security > 0) {
    out.push({
      rule: "security-updates",
      severity: updates.security >= 10 ? "high" : "medium",
      title: `待安装安全更新 ${updates.security} 个（共 ${updates.total} 个待更新）`,
      facts: [
        {
          kind: "security.updates",
          total: updates.total,
          security: updates.security,
          source: updates.source,
        },
      ],
      suggestedAction: suggested("apt.upgrade", {}),
    });
  }

  // 5) 失败的 systemd 单元
  for (const unit of facts.services?.systemFailed ?? []) {
    out.push({
      rule: "failed-unit",
      severity: "medium",
      title: `失败的 systemd 单元：${unit.unit}`,
      facts: [{ kind: "security.failedUnit", ...unit }],
      suggestedAction: suggested("services.restart", { unit: unit.unit }),
    });
  }

  out.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.rule.localeCompare(b.rule) ||
      a.title.localeCompare(b.title),
  );
  return out;
}

/** 实时采集事实并计算候选；单项事实失败不影响其余规则。 */
export async function computeCandidates(db: DatabaseSync): Promise<Candidate[]> {
  const facts: CandidateFacts = {};
  const settle = async <T>(task: Promise<T>): Promise<T | undefined> => {
    try {
      return await task;
    } catch {
      return undefined;
    }
  };
  const [listeners, credentials, sshd, updates, services] = await Promise.all([
    settle(networkModel.listListeners(db)),
    settle(Promise.resolve(securityModel.credentialsFacts())),
    settle(securityModel.sshdFacts()),
    settle(securityModel.updatesFacts()),
    settle(securityModel.servicesFacts()),
  ]);
  if (listeners) facts.listeners = listeners;
  if (credentials) facts.credentials = credentials;
  if (sshd) facts.sshd = sshd;
  if (updates) facts.updates = updates;
  if (services) facts.services = services;
  return candidatesFromFacts(facts);
}
