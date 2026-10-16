import { readFileSync, readlinkSync } from "node:fs";
import { run } from "../../core/exec.ts";
import type { PortEntry, PortProcess, PortScope } from "./types.ts";

// ---------------------------------------------------------------------------
// 纯解析函数（导出以便单测；不产生副作用）
// ---------------------------------------------------------------------------

/** 拆分 "host:port"（兼容 IPv6 的 [::1]:8080 与 *:546）。 */
export function splitAddress(local: string): { address: string; port: number | null } {
  const idx = local.lastIndexOf(":");
  if (idx < 0) return { address: local, port: null };
  const address = local.slice(0, idx);
  const portText = local.slice(idx + 1);
  return { address, port: /^\d+$/.test(portText) ? Number(portText) : null };
}

/** 判断绑定范围。 */
export function addressScope(address: string): PortScope {
  const host = address
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/%.*$/, ""); // 去掉 IPv6 的 %zone
  if (host === "localhost" || host.startsWith("127.") || host === "::1") return "loopback";
  if (host === "*" || host === "0.0.0.0" || host === "::") return "any";
  return "other";
}

/** 从 ss 的 users:(("name",pid=N,fd=M),...) 字段解析出进程列表。 */
export function parseProcesses(field: string): PortProcess[] {
  const out: PortProcess[] = [];
  const re = /\("([^"]+)",pid=(\d+),fd=(\d+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(field)) !== null) {
    out.push({ name: match[1] ?? "", pid: Number(match[2]), fd: Number(match[3]) });
  }
  return out;
}

/**
 * 解析 `ss -tulpnH` 输出。
 * 每行：Netid State Recv-Q Send-Q Local Peer [process]
 * 无表头时也安全：表头行因端口非数字而被跳过。
 */
export function parseSsOutput(stdout: string): PortEntry[] {
  const entries: PortEntry[] = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    const tokens = text.split(/\s+/);
    if (tokens.length < 6) continue;

    const protocol = (tokens[0] ?? "").toLowerCase();
    const state = tokens[1] ?? "";
    const local = tokens[4] ?? "";
    const peer = tokens[5] ?? "";
    const { address, port } = splitAddress(local);
    if (port === null) continue;

    entries.push({
      protocol,
      state,
      address,
      port,
      peer,
      scope: addressScope(address),
      processes: parseProcesses(tokens.slice(6).join(" ")),
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// 进程信息补全（best-effort，非本人进程可能受限）
// ---------------------------------------------------------------------------

function readUidMap(): Map<number, string> {
  const map = new Map<number, string>();
  try {
    for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
      const parts = line.split(":");
      const name = parts[0];
      const uid = Number(parts[2]);
      if (name && Number.isInteger(uid)) map.set(uid, name);
    }
  } catch {
    // 忽略：无 /etc/passwd 时退化为不显示用户名
  }
  return map;
}

interface ProcInfo {
  user?: string;
  cwd?: string;
  exe?: string;
  cmdline?: string;
}

function readProcInfo(pid: number, users: Map<number, string>): ProcInfo {
  const base = `/proc/${pid}`;
  const info: ProcInfo = {};
  try {
    info.cwd = readlinkSync(`${base}/cwd`);
  } catch {
    // 非本人进程可能无权读取
  }
  try {
    info.exe = readlinkSync(`${base}/exe`);
  } catch {
    // 同上（内核线程 / 无权限）
  }
  try {
    const raw = readFileSync(`${base}/cmdline`, "utf8").replace(/\0/g, " ").trim();
    if (raw) info.cmdline = raw;
  } catch {
    // 同上
  }
  try {
    const status = readFileSync(`${base}/status`, "utf8");
    const uidLine = /^Uid:\s+(\d+)/m.exec(status);
    if (uidLine) info.user = users.get(Number(uidLine[1]));
  } catch {
    // 同上
  }
  return info;
}

// ---------------------------------------------------------------------------
// 对外能力
// ---------------------------------------------------------------------------

export interface ListeningResult {
  entries: PortEntry[];
  exposed: number;
}

/** 列出本机监听端口（TCP + UDP），并补全占用进程信息。 */
export async function listListening(): Promise<ListeningResult> {
  // -t tcp, -u udp, -l listening, -p 进程, -n 数字端口, -H 无表头
  const result = await run("ss", ["-tulpnH"], { timeoutMs: 15_000 });
  const entries = parseSsOutput(result.stdout);

  const users = readUidMap();
  const infoCache = new Map<number, ProcInfo>();
  for (const entry of entries) {
    entry.processes = entry.processes.map((proc) => {
      let info = infoCache.get(proc.pid);
      if (!info) {
        info = readProcInfo(proc.pid, users);
        infoCache.set(proc.pid, info);
      }
      return { ...proc, ...info };
    });
  }

  entries.sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
  const exposed = entries.filter((entry) => entry.scope !== "loopback").length;
  return { entries, exposed };
}

/** 概览统计。 */
export async function portStats(): Promise<{ total: number; exposed: number; processes: number }> {
  const { entries, exposed } = await listListening();
  const pids = new Set<number>();
  for (const entry of entries) for (const proc of entry.processes) pids.add(proc.pid);
  return { total: entries.length, exposed, processes: pids.size };
}
