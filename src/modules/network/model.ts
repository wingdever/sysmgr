import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../../core/config.ts";
import { run } from "../../core/exec.ts";
import { agentAvailable, callAgent } from "../../core/privileged.ts";
import * as portsModel from "../ports/model.ts";
import type { PortEntry } from "../ports/types.ts";
import { listAllow } from "./store.ts";
import {
  insertTrafficSamples,
  pruneTrafficSamples,
  readTrafficRows,
  summarizeTraffic,
  type TrafficHistory,
} from "./traffic-store.ts";
import type {
  CertFacts,
  FirewallFacts,
  InterfaceCounter,
  InterfaceTraffic,
  ListenerFact,
  NginxSiteFacts,
  NginxFacts,
  NftFacts,
  TrafficConnection,
  TrafficFacts,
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
// 网络流量：接口计数器与速率、连接字节统计
// ---------------------------------------------------------------------------

/** 解析 `ss -tuanpiH`：每条 socket 一行，TCP 的信息行（已缩进）给出 bytes_sent / bytes_received。 */
export function parseSsTraffic(stdout: string): TrafficConnection[] {
  const conns: TrafficConnection[] = [];
  let current: TrafficConnection | null = null;
  for (const raw of stdout.split("\n")) {
    if (!raw.trim()) continue;
    if (/^\s/.test(raw)) {
      if (!current) continue;
      const sent = /bytes_sent:(\d+)/.exec(raw);
      const recv = /bytes_received:(\d+)/.exec(raw);
      if (sent) current.txBytes = Number(sent[1]);
      if (recv) current.rxBytes = Number(recv[1]);
      continue;
    }
    const tokens = raw.trim().split(/\s+/);
    if (tokens.length < 6) {
      current = null;
      continue;
    }
    const protocol = (tokens[0] ?? "").toLowerCase();
    if (!["tcp", "udp", "raw", "sctp"].some((p) => protocol.startsWith(p))) {
      current = null;
      continue;
    }
    const rest = tokens.slice(6).join(" ");
    const procMatch = /\("([^"]+)",pid=(\d+)/.exec(rest);
    current = {
      protocol,
      state: tokens[1] ?? "",
      local: tokens[4] ?? "",
      peer: tokens[5] ?? "",
      process: procMatch ? (procMatch[1] ?? null) : null,
      pid: procMatch ? Number(procMatch[2]) : null,
      rxBytes: null,
      txBytes: null,
    };
    conns.push(current);
  }
  return conns;
}

function readInt(path: string): number {
  try {
    const value = Number(readFileSync(path, "utf8").trim());
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** 读取各网络接口的累计计数器（/sys/class/net，无需 root）。 */
export function readInterfaceCounters(): Array<InterfaceCounter & { operstate: string }> {
  const out: Array<InterfaceCounter & { operstate: string }> = [];
  let names: string[];
  try {
    names = readdirSync("/sys/class/net");
  } catch {
    return out;
  }
  for (const name of names.sort()) {
    const dir = `/sys/class/net/${name}`;
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const stat = join(dir, "statistics");
    let operstate = "unknown";
    try {
      operstate = readFileSync(join(dir, "operstate"), "utf8").trim();
    } catch {
      // 保持 unknown
    }
    out.push({
      name,
      rxBytes: readInt(join(stat, "rx_bytes")),
      txBytes: readInt(join(stat, "tx_bytes")),
      rxPackets: readInt(join(stat, "rx_packets")),
      txPackets: readInt(join(stat, "tx_packets")),
      operstate,
    });
  }
  return out;
}

/** 由前后两次接口计数器计算速率（bps）；计数器回绕/接口消失时按 0 处理。 */
export function computeInterfaceTraffic(
  prev: readonly (InterfaceCounter & { operstate?: string })[] | null,
  curr: readonly (InterfaceCounter & { operstate?: string })[],
  dtSec: number,
): InterfaceTraffic[] {
  const prevByName = new Map((prev ?? []).map((item) => [item.name, item]));
  return curr.map((item) => {
    const before = prevByName.get(item.name);
    let rxRateBps = 0;
    let txRateBps = 0;
    if (before && dtSec > 0) {
      rxRateBps = Math.max(0, Math.round(((item.rxBytes - before.rxBytes) * 8) / dtSec));
      txRateBps = Math.max(0, Math.round(((item.txBytes - before.txBytes) * 8) / dtSec));
    }
    return {
      name: item.name,
      rxBytes: item.rxBytes,
      txBytes: item.txBytes,
      rxPackets: item.rxPackets,
      txPackets: item.txPackets,
      rxRateBps,
      txRateBps,
      operstate: item.operstate ?? "unknown",
    };
  });
}

let lastTrafficSample: { at: number; counters: Array<InterfaceCounter & { operstate: string }> } | null = null;

/** 采样一次接口流量（含与上次采样的差分速率）；不涉及连接查询。 */
export function sampleInterfaceTraffic(now = Date.now()): {
  interfaces: InterfaceTraffic[];
  intervalMs: number | null;
  first: boolean;
} {
  const counters = readInterfaceCounters();
  const first = lastTrafficSample === null;
  const dtSec = lastTrafficSample ? (now - lastTrafficSample.at) / 1000 : 0;
  const interfaces = computeInterfaceTraffic(lastTrafficSample?.counters ?? null, counters, dtSec);
  const intervalMs = lastTrafficSample ? now - lastTrafficSample.at : null;
  lastTrafficSample = { at: now, counters };
  return { interfaces, intervalMs, first };
}

/** 实时网络流量：接口累计与速率（两次采样差分）+ 连接字节（经助手 root ss 取得）。 */
export async function trafficFacts(): Promise<TrafficFacts> {
  const notes: string[] = [];
  const now = Date.now();
  const sampled = sampleInterfaceTraffic(now);
  const interfaces = sampled.interfaces;
  const intervalMs = sampled.intervalMs;
  if (sampled.first) notes.push("首次采样：速率从下一次刷新开始计算");

  let ssOut: string | null = await helperRead("network.ssTraffic");
  if (ssOut === null) {
    const local = await run(config.ss, ["-tuanpiH"], { timeoutMs: 10_000 });
    ssOut = local.stdout;
    notes.push("特权助手不可用：连接字节仅含本用户可见的套接字");
  }
  const connections = parseSsTraffic(ssOut)
    .filter((conn) => conn.state === "ESTAB" || conn.state === "UNCONN" || conn.state === "LISTEN")
    .sort(
      (a, b) =>
        (b.rxBytes ?? 0) + (b.txBytes ?? 0) - ((a.rxBytes ?? 0) + (a.txBytes ?? 0)) ||
        a.protocol.localeCompare(b.protocol),
    )
    .slice(0, 50);

  return { sampledAt: now, intervalMs, interfaces, connections, notes };
}

// ---------------------------------------------------------------------------
// 流量历史（采样落库、滚动清理、按窗口聚合并找尖峰）
// ---------------------------------------------------------------------------

/** 采一次接口流量并写入历史表；顺带按保留期清理旧采样。返回写入的接口数。 */
export function recordTrafficSample(
  db: DatabaseSync,
  now = Date.now(),
  opts: { sampleSec?: number; retentionHours?: number } = {},
): number {
  const sampled = sampleInterfaceTraffic(now);
  insertTrafficSamples(db, now, sampled.interfaces);
  const cutoff = now - Math.max(1, opts.retentionHours ?? config.trafficRetentionHours) * 3600_000;
  pruneTrafficSamples(db, cutoff);
  return sampled.interfaces.length;
}

/** 读取某接口（默认选有数据且非 lo 的接口）最近 hours 小时的聚合历史与疑似尖峰。 */
export function trafficHistory(
  db: DatabaseSync,
  opts: { interface?: string; hours?: number; maxPoints?: number } = {},
  now = Date.now(),
): TrafficHistory {
  const hours = Math.min(24 * 30, Math.max(1, Math.round(opts.hours ?? 24)));
  const maxPoints = Math.min(2000, Math.max(10, Math.round(opts.maxPoints ?? 240)));
  let iface = (opts.interface ?? "").trim();
  if (!iface) {
    const row = db
      .prepare(
        "SELECT interface FROM traffic_sample WHERE interface <> 'lo' ORDER BY sampled_at DESC LIMIT 1",
      )
      .get() as { interface?: string } | undefined;
    iface =
      row?.interface ??
      ((db.prepare("SELECT interface FROM traffic_sample ORDER BY sampled_at DESC LIMIT 1").get() as
        | { interface?: string }
        | undefined)?.interface ??
        "");
  }
  const since = now - hours * 3600_000;
  const rows = iface ? readTrafficRows(db, iface, since, now) : [];
  const summary = summarizeTraffic(rows, maxPoints);
  return { ...summary, interface: iface, hours };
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
