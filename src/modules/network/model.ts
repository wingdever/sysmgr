import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../../core/config.ts";
import { run } from "../../core/exec.ts";
import { agentAvailable, callAgent } from "../../core/privileged.ts";
import * as portsModel from "../ports/model.ts";
import type { PortEntry } from "../ports/types.ts";
import { listAllow } from "./store.ts";
import type {
  CertFacts,
  FirewallFacts,
  ListenerFact,
  NginxSiteFacts,
  NginxFacts,
  NftFacts,
  UfwFacts,
} from "./types.ts";

// ---------------------------------------------------------------------------
// 特权只读事实：经助手取（未安装助手时返回 null，由调用方降级）
// ---------------------------------------------------------------------------

async function helperRead(action: string): Promise<string | null> {
  if (!agentAvailable()) return null;
  try {
    const reply = await callAgent({ action });
    if (!reply.ok && !reply.stdout) return null;
    return reply.stdout;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 纯解析函数（导出以便单测；不产生副作用）
// ---------------------------------------------------------------------------

/** 解析 `ufw status verbose` 输出。 */
export function parseUfwStatus(stdout: string): UfwFacts {
  const lines = stdout.split("\n").map((line) => line.trim());
  let status: UfwFacts["status"] = "unknown";
  let logging: string | null = null;
  let defaults: string | null = null;
  const rules: string[] = [];
  let inRules = false;
  for (const line of lines) {
    if (!line) continue;
    if (/^Status:\s*/i.test(line)) {
      const value = line.slice(line.indexOf(":") + 1).trim().toLowerCase();
      status = value === "active" ? "active" : value === "inactive" ? "inactive" : "unknown";
      continue;
    }
    if (/^Logging:\s*/i.test(line)) {
      logging = line.slice(line.indexOf(":") + 1).trim();
      continue;
    }
    if (/^Default:\s*/i.test(line)) {
      defaults = line.slice(line.indexOf(":") + 1).trim();
      continue;
    }
    if (/^-{3,}\s/.test(line) || /^--\s+-{3,}/.test(line)) {
      inRules = true;
      continue;
    }
    if (/^New profiles:/i.test(line)) continue;
    if (inRules) {
      if (/^To\s+Action\s+From$/i.test(line)) continue;
      rules.push(line.replace(/\s+/g, " "));
    }
  }
  return { source: "helper", status, logging, defaults, rules };
}

/** 解析 nginx 配置文件片段：listen / server_name / proxy_pass / ssl_certificate。 */
export function parseNginxConfig(file: string, text: string): NginxSiteFacts {
  const site: NginxSiteFacts = {
    file,
    listen: [],
    serverName: [],
    proxyPass: [],
    sslCertificates: [],
  };
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = /^(listen|server_name|proxy_pass|ssl_certificate)\s+([^;]+);/.exec(line);
    if (!match) continue;
    const key = match[1];
    const value = (match[2] ?? "").trim();
    if (key === "listen") site.listen.push(value);
    else if (key === "server_name") site.serverName.push(...value.split(/\s+/).filter(Boolean));
    else if (key === "proxy_pass") site.proxyPass.push(value);
    else if (key === "ssl_certificate") site.sslCertificates.push(value);
  }
  return site;
}

/** 解析 `openssl x509 -enddate -noout` 输出："notAfter=Jan  1 00:00:00 2027 GMT"。 */
export function parseX509Enddate(stdout: string, now = Date.now()): { notAfter: string; daysLeft: number } | null {
  const match = /notAfter=(.+)$/m.exec(stdout);
  if (!match) return null;
  const dateText = (match[1] ?? "").replace(/\s+/g, " ").trim();
  const ms = Date.parse(dateText);
  if (!Number.isFinite(ms)) return null;
  return {
    notAfter: new Date(ms).toISOString(),
    daysLeft: Math.floor((ms - now) / 86_400_000),
  };
}

/** 从 nginx.conf 之外的 ufw 配置文件读启用状态（无助手时的降级）。 */
export function parseUfwConf(confText: string): "active" | "inactive" | "unknown" {
  const match = /^ENABLED\s*=\s*"?([^\n"]*)"?/m.exec(confText);
  if (!match) return "unknown";
  const value = (match[1] ?? "").trim().toLowerCase();
  if (value === "yes" || value === "true") return "active";
  if (value === "no" || value === "false") return "inactive";
  return "unknown";
}

// ---------------------------------------------------------------------------
// 监听与暴露面
// ---------------------------------------------------------------------------

/** 把监听条目转成带暴露面判定与放行对照的事实。 */
export function buildListenerFacts(
  entries: readonly PortEntry[],
  allowedTargets: ReadonlySet<string>,
): ListenerFact[] {
  return entries.map((entry) => {
    const target = `${entry.protocol}/${entry.port}`;
    const exposed = entry.scope !== "loopback";
    return {
      protocol: entry.protocol,
      address: entry.address,
      port: entry.port,
      scope: entry.scope,
      exposed,
      allowlisted: exposed && allowedTargets.has(target),
      target,
      processes: entry.processes.map((proc) => ({
        name: proc.name,
        pid: proc.pid,
        fd: proc.fd,
        ...(proc.user ? { user: proc.user } : {}),
      })),
    };
  });
}

export interface ListenerFactsResult {
  entries: ListenerFact[];
  exposed: number;
  unlisted: ListenerFact[];
}

/** 实时监听 + 暴露面 + 放行对账。优先经助手取带完整进程归属的 `ss`，否则本机直采。 */
export async function listListeners(db: DatabaseSync): Promise<ListenerFactsResult> {
  let entries: PortEntry[];
  const viaHelper = await helperRead("network.ssListening");
  if (viaHelper !== null) {
    entries = portsModel.parseSsOutput(viaHelper);
  } else {
    entries = (await portsModel.listListening()).entries;
  }
  const allowed = new Set(
    listAllow(db, "listener").map((entry) => entry.target),
  );
  const facts = buildListenerFacts(entries, allowed);
  facts.sort(
    (a, b) =>
      Number(b.exposed) - Number(a.exposed) ||
      a.port - b.port ||
      a.protocol.localeCompare(b.protocol),
  );
  const exposed = facts.filter((entry) => entry.exposed).length;
  const unlisted = facts.filter((entry) => entry.exposed && !entry.allowlisted);
  return { entries: facts, exposed, unlisted };
}

// ---------------------------------------------------------------------------
// 防火墙
// ---------------------------------------------------------------------------

/** nft / ufw 的规则与状态摘要。助手未安装时 ufw 降级读配置文件、nft 标不可用。 */
export async function firewallFacts(): Promise<FirewallFacts> {
  const [ufwOut, nftOut] = await Promise.all([
    helperRead("network.ufwStatus"),
    helperRead("network.nftRuleset"),
  ]);

  let ufw: UfwFacts;
  if (ufwOut !== null) {
    ufw = parseUfwStatus(ufwOut);
  } else {
    let status: UfwFacts["status"] = "unknown";
    let note = "特权助手不可用，仅能从 /etc/ufw/ufw.conf 读启用状态";
    try {
      status = parseUfwConf(readFileSync("/etc/ufw/ufw.conf", "utf8"));
    } catch {
      note = "特权助手不可用且无法读取 /etc/ufw/ufw.conf";
    }
    ufw = { source: existsSync("/etc/ufw") ? "file" : "none", status, logging: null, defaults: null, rules: [], note };
  }

  const nft: NftFacts =
    nftOut !== null
      ? { source: "helper", available: true, text: nftOut.trim() }
      : { source: "none", available: false, text: null, note: "特权助手不可用，无法读取 nft 规则" };

  return { ufw, nft };
}

// ---------------------------------------------------------------------------
// nginx 与 TLS 证书
// ---------------------------------------------------------------------------

const NGINX_DIRS = ["/etc/nginx/sites-enabled", "/etc/nginx/conf.d"] as const;

/** 读取 nginx 站点配置与 TLS 证书到期时间（只读元数据）。 */
export async function nginxFacts(): Promise<NginxFacts> {
  const sites: NginxSiteFacts[] = [];
  const notes: string[] = [];
  for (const dir of NGINX_DIRS) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      const file = join(dir, name);
      try {
        const text = readFileSync(file, "utf8");
        sites.push(parseNginxConfig(file, text));
      } catch (error) {
        notes.push(`无法读取 ${file}：${(error as Error).message}`);
      }
    }
  }
  if (sites.length === 0) notes.push("未找到可读的 nginx 站点配置（/etc/nginx/sites-enabled、/etc/nginx/conf.d）");

  const certPaths = [...new Set(sites.flatMap((site) => site.sslCertificates))];
  const certs: CertFacts[] = [];
  for (const path of certPaths) {
    if (!path.startsWith("/") || path.includes("\0")) continue;
    const result = await run(config.openssl, ["x509", "-enddate", "-noout", "-in", path], {
      timeoutMs: 10_000,
    });
    if (!result.ok) {
      certs.push({
        path,
        notAfter: null,
        daysLeft: null,
        error: (result.stderr || "无法读取证书").trim().slice(0, 200),
      });
      continue;
    }
    const parsed = parseX509Enddate(result.stdout);
    certs.push(
      parsed
        ? { path, notAfter: parsed.notAfter, daysLeft: parsed.daysLeft }
        : { path, notAfter: null, daysLeft: null, error: "无法解析 notAfter" },
    );
  }
  return { sites, certs, notes };
}
