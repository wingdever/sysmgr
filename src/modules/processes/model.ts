import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { loadavg, totalmem, uptime, cpus } from "node:os";
import { run } from "../../core/exec.ts";
import type { SummaryItem } from "../../core/types.ts";
import * as portsModel from "../ports/model.ts";
import type { PortEntry } from "../ports/types.ts";
import type {
  ParsedStat,
  ParsedStatus,
  ProcessDetail,
  ProcessInfo,
  ProcessesResult,
  ProcessesStats,
  RankedProcess,
  RelatedProcess,
} from "./types.ts";

// ---------------------------------------------------------------------------
// processes 模块：Model 层。本机进程快照。
//
// 数据源：`/proc`（stat / status / cmdline / exe / cwd）+ `/etc/passwd`。
// **全只读、无表、无特权、不改 core/`**。唯一的外部命令是 `getconf CLK_TCK`
// （拿时钟频率以算 CPU%；拿不到就退回 100 —— 见 clockTick）。
//
// 纯函数（parseStat / parseStatus / assembleProcess / buildStats / ancestryOf /
// childrenOf）导出以便单测；listProcesses / processDetail 做实时取证。
//
// 详见 docs/processes.md。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 纯解析：/proc/<pid>/stat
// ---------------------------------------------------------------------------
//
// stat 的坑：第 2 字段 comm 用括号包着，**可以含空格和括号**（如 `(Web Content)`、
// `(node) foo`）。所以不能用 split(" ") —— 先按**最后一个 `)`** 切开。
// 切开后 rest[i] 对应 stat 的第 (i + 3) 字段：
//   rest[0]=state(3) rest[1]=ppid(4) rest[11]=utime(14) rest[12]=stime(15)
//   rest[17]=num_threads(20) rest[19]=starttime(22)

export function parseStat(text: string): ParsedStat | null {
  const lparen = text.indexOf("(");
  const rparen = text.lastIndexOf(")");
  if (lparen < 0 || rparen <= lparen) return null;

  const pid = Number(text.slice(0, lparen).trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;

  const name = text.slice(lparen + 1, rparen);
  const rest = text.slice(rparen + 2).trim().split(/\s+/);
  const state = rest[0] ?? "";
  if (!state) return null;

  const num = (value: string | undefined): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  return {
    pid,
    name,
    state,
    ppid: num(rest[1]),
    utimeTicks: num(rest[11]),
    stimeTicks: num(rest[12]),
    threads: num(rest[17]),
    startTicks: num(rest[19]),
  };
}

// ---------------------------------------------------------------------------
// 纯解析：/proc/<pid>/status
// ---------------------------------------------------------------------------
//
// 走 status 而不是 statm 算内存：status 直接给 `VmRSS: 1234 kB`，
// **不需要知道页大小**（statm 给的是页数，得再乘页面大小，多一个假设）。

export function parseStatus(text: string): ParsedStatus {
  const name = /^Name:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? null;
  const uidRaw = /^Uid:\s+(\d+)/m.exec(text)?.[1];
  const vszRaw = /^VmSize:\s+(\d+)\s*kB/m.exec(text)?.[1];
  const rssRaw = /^VmRSS:\s+(\d+)\s*kB/m.exec(text)?.[1];
  const threadsRaw = /^Threads:\s+(\d+)/m.exec(text)?.[1];
  const toBytes = (kb: string | undefined): number | null =>
    kb === undefined ? null : Number(kb) * 1024;
  return {
    name,
    uid: uidRaw === undefined ? null : Number(uidRaw),
    rssBytes: toBytes(rssRaw),
    vszBytes: toBytes(vszRaw),
    threads: threadsRaw === undefined ? null : Number(threadsRaw),
  };
}

// ---------------------------------------------------------------------------
// 纯函数：状态字母 → 说明
// ---------------------------------------------------------------------------

const STATE_LABELS: Record<string, string> = {
  R: "运行",
  S: "睡眠",
  D: "不可中断(IO)",
  Z: "僵尸",
  T: "已停止",
  t: "跟踪停止",
  I: "空闲(内核)",
  X: "已死",
  x: "已死",
  K: "唤醒(内核)",
  W: "换页(内核)",
  P: "驻留(内核)",
};

export function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

// ---------------------------------------------------------------------------
// 纯函数：已知特殊进程的说明
// ---------------------------------------------------------------------------
//
// 只有用户空间进程树的根（PID 1）和内核线程的祖先（PID 2）值得写死一段说明——
// 它们是"几乎总在那里、但看不出在干嘛"的两个进程。**必须同时匹配 pid 与 comm**：
// 容器 / 特殊 init 下 PID 1 可能不是 systemd，这时宁可不说话，也不套错说明。

interface KnownProcess {
  pid: number;
  name: string;
  desc: string;
}

const KNOWN_PROCESSES: readonly KnownProcess[] = [
  {
    pid: 1,
    name: "systemd",
    desc:
      "用户空间所有进程的祖先。内核启动完成后执行 /usr/lib/systemd/systemd，它接管 PID 1。" +
      "职责：初始化系统、启动并管理所有服务（unit）、挂载文件系统、管理 cgroup / 会话 / 登录、" +
      "处理信号与孤儿进程收养（reparent），并提供 D-Bus、日志（journald）、定时器、socket 激活等。" +
      "它是用户态的 init 系统，是用户空间进程树的根。",
  },
  {
    pid: 2,
    name: "kthreadd",
    desc:
      "内核线程的祖先，由内核在启动早期直接 kernel_thread() 创建，属于内核空间。" +
      "职责只有一件：循环调用 create_kthread()，负责 fork 出所有其它内核线程" +
      "（kworker、kswapd、kcompactd、ksoftirqd、migration、rcu_* 等）；它本身不执行具体工作，" +
      "是个\"内核线程工厂\"。这些内核线程没有用户地址空间（mm 为空），只在内核态运行。",
  },
];

/** 命中已知特殊进程则返回说明，否则 `null`。 */
export function knownDescription(pid: number, name: string): string | null {
  const hit = KNOWN_PROCESSES.find((entry) => entry.pid === pid && entry.name === name);
  return hit ? hit.desc : null;
}

// ---------------------------------------------------------------------------
// 纯函数：把一份取样组装成 ProcessInfo
// ---------------------------------------------------------------------------

export interface AssembleInput {
  stat: ParsedStat;
  status: ParsedStatus;
  cmdline: string;
  exe?: string | null;
  cwd?: string | null;
  user: string | null;
  uid: number;
  memTotalBytes: number;
  clkTick: number;
  uptimeSec: number;
  nowMs: number;
}

export function assembleProcess(input: AssembleInput): ProcessInfo {
  const { stat, status } = input;
  const cmdline = input.cmdline.trim();
  const ticks = stat.utimeTicks + stat.stimeTicks;
  const elapsedSec = Math.max(0, input.uptimeSec - stat.startTicks / input.clkTick);
  const rssBytes = status.rssBytes ?? 0;

  // CPU% = 生命周期平均（同 ps 的默认口径）：
  //   已消耗 CPU 秒 / 已运行秒 × 100。单次读取只能给平均，无法给瞬时。
  const cpuPercent = elapsedSec > 0 ? (100 * (ticks / input.clkTick)) / elapsedSec : 0;
  const memPercent =
    input.memTotalBytes > 0 ? (rssBytes / input.memTotalBytes) * 100 : 0;

  // 内核线程没有 cmdline（也没有 exe）；僵尸也没 cmdline，但要区分开。
  const kernelThread = cmdline === "" && stat.state !== "Z";

  return {
    pid: stat.pid,
    ppid: stat.ppid,
    name: stat.name,
    uid: input.uid,
    user: input.user,
    state: stat.state,
    stateLabel: stateLabel(stat.state),
    cpuPercent,
    memPercent,
    rssBytes,
    vszBytes: status.vszBytes ?? 0,
    threads: status.threads ?? stat.threads,
    startedAtMs: input.nowMs - elapsedSec * 1000,
    elapsedSec,
    // 说明只在详情里填（列表里恒为 null，避免为 400+ 个进程带上无用字段）
    desc: null,
    exe: input.exe ?? null,
    cwd: input.cwd ?? null,
    cmdline,
    command: cmdline || input.exe || `[${stat.name}]`,
    kernelThread,
  };
}

// ---------------------------------------------------------------------------
// 纯函数：汇总 + 排行榜
// ---------------------------------------------------------------------------

export interface BuildStatsResult {
  stats: ProcessesStats;
  topCpu: RankedProcess | null;
  topMem: RankedProcess | null;
}

function rank(
  items: readonly ProcessInfo[],
  value: (item: ProcessInfo) => number,
  pick: (item: ProcessInfo, value: number) => RankedProcess,
): RankedProcess | null {
  let best: ProcessInfo | null = null;
  let bestValue = 0;
  for (const item of items) {
    const current = value(item);
    if (current > bestValue) {
      best = item;
      bestValue = current;
    }
  }
  return best ? pick(best, bestValue) : null;
}

export function buildStats(items: readonly ProcessInfo[]): BuildStatsResult {
  const uids = new Set<number>();
  let running = 0;
  let sleeping = 0;
  let zombie = 0;
  let uninterruptible = 0;
  let kernelThreads = 0;
  for (const item of items) {
    uids.add(item.uid);
    if (item.state === "R") running += 1;
    else if (item.state === "S") sleeping += 1;
    else if (item.state === "Z") zombie += 1;
    else if (item.state === "D") uninterruptible += 1;
    if (item.kernelThread) kernelThreads += 1;
  }

  const stats: ProcessesStats = {
    total: items.length,
    running,
    sleeping,
    zombie,
    uninterruptible,
    kernelThreads,
    users: uids.size,
  };

  return {
    stats,
    topCpu: rank(
      items,
      (item) => item.cpuPercent,
      (item, value) => ({ pid: item.pid, name: item.name, command: item.command, value }),
    ),
    topMem: rank(
      items,
      (item) => item.rssBytes,
      (item, value) => ({ pid: item.pid, name: item.name, command: item.command, value }),
    ),
  };
}

// ---------------------------------------------------------------------------
// 纯函数：父子关系
// ---------------------------------------------------------------------------

/** 从 `pid` 的直接父进程一路向上到 init；防环、限深。 */
export function ancestryOf(
  pid: number,
  byPid: ReadonlyMap<number, ProcessInfo>,
  maxDepth = 64,
): RelatedProcess[] {
  const out: RelatedProcess[] = [];
  const seen = new Set<number>([pid]);
  let current = byPid.get(pid)?.ppid ?? 0;
  let depth = 0;
  while (current > 0 && depth < maxDepth) {
    const node = byPid.get(current);
    if (!node || seen.has(current)) break;
    seen.add(current);
    out.push({ pid: node.pid, name: node.name, command: node.command, relation: "parent" });
    current = node.ppid;
    depth += 1;
  }
  return out;
}

export function childrenOf(pid: number, items: readonly ProcessInfo[]): RelatedProcess[] {
  return items
    .filter((item) => item.ppid === pid)
    .sort((a, b) => a.pid - b.pid)
    .map((item) => ({
      pid: item.pid,
      name: item.name,
      command: item.command,
      relation: "child" as const,
    }));
}

/** 某进程正在监听的端口（按 pid 匹配 `ss` 的进程集合）。 */
export function portsFor(
  pid: number,
  entries: readonly PortEntry[],
): Array<{ port: number; protocol: string; scope: string | null }> {
  const out: Array<{ port: number; protocol: string; scope: string | null }> = [];
  for (const entry of entries) {
    if (entry.processes.some((proc) => proc.pid === pid)) {
      out.push({ port: entry.port, protocol: entry.protocol, scope: entry.scope });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 实时取证（/proc）
// ---------------------------------------------------------------------------

const CLK_TCK_FALLBACK = 100;
let clkTickCache: number | null = null;

/**
 * 时钟频率（每秒的 jiffies），用于把 stat 里的 CPU/启动时间换算成秒。
 * 走 `getconf CLK_TCK`（本机 100）；拿不到就退回 100（Linux 的 USER_HZ 几乎总是 100）。
 * 结果缓存，进程生命周期内只查一次。
 */
export async function clockTick(): Promise<number> {
  if (clkTickCache !== null) return clkTickCache;
  const result = await run("getconf", ["CLK_TCK"], { timeoutMs: 5000 });
  const value = Number(result.stdout.trim());
  clkTickCache = Number.isInteger(value) && value > 0 ? value : CLK_TCK_FALLBACK;
  return clkTickCache;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // 进程可能在两次调用之间退出（ENOENT），或无权读取（EACCES）
    return null;
  }
}

function readLink(path: string): string | null {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

/** `/etc/passwd` 的 uid → 用户名映射（best-effort）。 */
function uidMap(): Map<number, string> {
  const map = new Map<number, string>();
  const text = readText("/etc/passwd");
  if (!text) return map;
  for (const line of text.split("\n")) {
    const parts = line.split(":");
    const name = parts[0];
    const uid = Number(parts[2]);
    if (name && Number.isInteger(uid)) map.set(uid, name);
  }
  return map;
}

function listPids(): number[] {
  try {
    return readdirSync("/proc")
      .filter((name) => /^\d+$/.test(name))
      .map(Number);
  } catch {
    return [];
  }
}

/** 全机进程快照（实时；不落库）。 */
export async function listProcesses(): Promise<ProcessesResult> {
  const clkTick = await clockTick();
  const users = uidMap();
  const memTotalBytes = totalmem();
  const uptimeSec = uptime();
  const nowMs = Date.now();
  const selfUid = typeof process.getuid === "function" ? process.getuid() : -1;

  const items: ProcessInfo[] = [];
  for (const pid of listPids()) {
    const statText = readText(`/proc/${pid}/stat`);
    if (!statText) continue;
    const stat = parseStat(statText);
    if (!stat) continue;

    const status = parseStatus(readText(`/proc/${pid}/status`) ?? "");
    const uid = status.uid ?? 0;
    const cmdline = (readText(`/proc/${pid}/cmdline`) ?? "").replace(/\0/g, " ").trim();

    items.push(
      assembleProcess({
        stat,
        status,
        cmdline,
        user: users.get(uid) ?? null,
        uid,
        memTotalBytes,
        clkTick,
        uptimeSec,
        nowMs,
      }),
    );
  }

  const { stats, topCpu, topMem } = buildStats(items);
  items.sort((a, b) => a.pid - b.pid);
  const load = loadavg();

  return {
    host: {
      cpus: cpus().length,
      loadAvg: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
      memTotalBytes,
      uptimeSec,
      selfUid,
      selfUser: users.get(selfUid) ?? null,
      sampledAtMs: nowMs,
    },
    stats,
    topCpu,
    topMem,
    items,
  };
}

/** 单项详情：比列表多出 `exe` / `cwd` / 监听端口 / 祖先链 / 子进程。 */
export async function processDetail(pid: number): Promise<ProcessDetail | null> {
  const snapshot = await listProcesses();
  const found = snapshot.items.find((item) => item.pid === pid);
  if (!found) return null;

  const exe = readLink(`/proc/${pid}/exe`);
  const cwd = readLink(`/proc/${pid}/cwd`);
  const item: ProcessInfo = {
    ...found,
    exe,
    cwd,
    desc: knownDescription(found.pid, found.name),
    command: found.cmdline || exe || `[${found.name}]`,
  };

  const byPid = new Map(snapshot.items.map((entry) => [entry.pid, entry]));
  const listening = await portsModel.listListening();

  return {
    item,
    ports: portsFor(pid, listening.entries),
    ancestry: ancestryOf(pid, byPid),
    children: childrenOf(pid, snapshot.items),
  };
}

/** 概览卡片：与模块页用同一个 listProcesses，保证数字一致。 */
export async function summaryItems(): Promise<SummaryItem[]> {
  const { stats } = await listProcesses();
  return [
    {
      label: "进程",
      value: stats.total,
      hint: `${stats.running} 运行中 · ${stats.kernelThreads} 内核线程`,
    },
  ];
}
