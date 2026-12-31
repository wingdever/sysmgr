import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../../core/config.ts";
import * as processesModel from "../processes/model.ts";
import type {
  MemoryFacts,
  MemoryHistory,
  MemoryHistoryPoint,
  MemoryPsi,
  MemoryTopProcess,
  PsiLine,
} from "./types.ts";

const KB = 1024;

/** 解析 /proc/meminfo：键 → 字节（有 kB 单位的乘 1024；HugePages 等计数原样保留）。 */
export function parseMeminfo(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const raw of text.split("\n")) {
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)(?:\s+kB)?/.exec(raw.trim());
    if (!match) continue;
    const value = Number(match[2]);
    if (!Number.isFinite(value)) continue;
    out[match[1] ?? ""] = /\bkB\s*$/.test(raw.trim()) ? value * KB : value;
  }
  return out;
}

function parsePsiLine(line: string): PsiLine | null {
  const avg10 = /avg10=([\d.]+)/.exec(line)?.[1];
  const avg60 = /avg60=([\d.]+)/.exec(line)?.[1];
  const avg300 = /avg300=([\d.]+)/.exec(line)?.[1];
  const total = /total=(\d+)/.exec(line)?.[1];
  if (avg10 === undefined || avg60 === undefined || avg300 === undefined) return null;
  return {
    avg10: Number(avg10),
    avg60: Number(avg60),
    avg300: Number(avg300),
    totalUs: Number(total ?? 0),
  };
}

/** 解析 /proc/pressure/memory（Linux PSI）。 */
export function parsePsi(text: string): MemoryPsi | null {
  let some: PsiLine | null = null;
  let full: PsiLine | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("some")) some = parsePsiLine(line);
    else if (line.startsWith("full")) full = parsePsiLine(line);
  }
  if (!some || !full) return null;
  return { some, full };
}

function pressureLevel(usedPercent: number, psi: MemoryPsi | null): MemoryFacts["pressure"] {
  if (usedPercent >= 95 || (psi && psi.some.avg10 >= 30)) return "high";
  if (usedPercent >= 85 || (psi && psi.some.avg10 >= 10)) return "warn";
  return "ok";
}

/** 读取内存事实（不列进程，供概览与采样使用）。 */
export function readMemoryFactsBase(): MemoryFacts {
  let meminfo: Record<string, number> = {};
  try {
    meminfo = parseMeminfo(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    // 读不到时以 0 兜底
  }
  let psi: MemoryPsi | null = null;
  try {
    psi = parsePsi(readFileSync("/proc/pressure/memory", "utf8"));
  } catch {
    psi = null;
  }
  const totalBytes = meminfo["MemTotal"] ?? 0;
  const freeBytes = meminfo["MemFree"] ?? 0;
  const availableBytes = meminfo["MemAvailable"] ?? freeBytes;
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const usedPercent = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
  const swapTotalBytes = meminfo["SwapTotal"] ?? 0;
  const swapFreeBytes = meminfo["SwapFree"] ?? 0;
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
  return {
    totalBytes,
    freeBytes,
    availableBytes,
    usedBytes,
    usedPercent,
    buffersBytes: meminfo["Buffers"] ?? 0,
    cachedBytes: (meminfo["Cached"] ?? 0) + (meminfo["SReclaimable"] ?? 0),
    sreclaimableBytes: meminfo["SReclaimable"] ?? 0,
    shmemBytes: meminfo["Shmem"] ?? 0,
    slabBytes: meminfo["Slab"] ?? 0,
    pageTablesBytes: meminfo["PageTables"] ?? 0,
    kernelStackBytes: meminfo["KernelStack"] ?? 0,
    dirtyBytes: meminfo["Dirty"] ?? 0,
    writebackBytes: meminfo["Writeback"] ?? 0,
    swapTotalBytes,
    swapFreeBytes,
    swapUsedBytes,
    swapUsedPercent: swapTotalBytes > 0 ? (swapUsedBytes / swapTotalBytes) * 100 : 0,
    commitLimitBytes: meminfo["CommitLimit"] ?? 0,
    committedAsBytes: meminfo["Committed_AS"] ?? 0,
    hugePagesTotal: meminfo["HugePages_Total"] ?? 0,
    hugePagesFree: meminfo["HugePages_Free"] ?? 0,
    hugePagesSizeBytes: meminfo["Hugepagesize"] ?? 0,
    psi,
    pressure: pressureLevel(usedPercent, psi),
    topProcesses: [],
  };
}

/** 读取完整内存事实（含 Top 进程列表，按 RSS 降序取前 limit 个）。 */
export async function readMemoryFacts(topLimit = 15): Promise<MemoryFacts> {
  const facts = readMemoryFactsBase();
  try {
    const result = await processesModel.listProcesses();
    const top: MemoryTopProcess[] = result.items
      .slice()
      .sort((a, b) => b.rssBytes - a.rssBytes || a.pid - b.pid)
      .slice(0, Math.max(1, topLimit))
      .map((item) => ({
        pid: item.pid,
        name: item.name,
        user: item.user,
        rssBytes: item.rssBytes,
        vszBytes: item.vszBytes,
        memPercent: item.memPercent,
        command: item.command,
      }));
    facts.topProcesses = top;
  } catch {
    facts.topProcesses = [];
  }
  return facts;
}

// ---------------------------------------------------------------------------
// 历史采样与聚合
// ---------------------------------------------------------------------------

export function insertMemorySample(db: DatabaseSync, facts: MemoryFacts, now: number): void {
  db.prepare(
    `INSERT INTO memory_sample
       (sampled_at, total, available, free, buffers, cached, swap_total, swap_free, psi_some10, psi_some60, psi_full10, used_percent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now,
    Math.round(facts.totalBytes),
    Math.round(facts.availableBytes),
    Math.round(facts.freeBytes),
    Math.round(facts.buffersBytes),
    Math.round(facts.cachedBytes),
    Math.round(facts.swapTotalBytes),
    Math.round(facts.swapFreeBytes),
    facts.psi?.some.avg10 ?? null,
    facts.psi?.some.avg60 ?? null,
    facts.psi?.full.avg10 ?? null,
    facts.usedPercent,
  );
}

export function pruneMemorySamples(db: DatabaseSync, cutoff: number): number {
  const result = db.prepare("DELETE FROM memory_sample WHERE sampled_at < ?").run(cutoff);
  return Number(result.changes);
}

/** 采一次内存并写入历史，按保留期清理旧采样。 */
export function recordMemorySample(
  db: DatabaseSync,
  now = Date.now(),
  opts: { retentionHours?: number } = {},
): void {
  const facts = readMemoryFactsBase();
  if (facts.totalBytes === 0) return;
  insertMemorySample(db, facts, now);
  const cutoff = now - Math.max(1, opts.retentionHours ?? config.memoryRetentionHours) * 3600_000;
  pruneMemorySamples(db, cutoff);
}

interface MemoryRow {
  at: number;
  available: number;
  swapTotal: number;
  swapFree: number;
  psiSome10: number | null;
  usedPercent: number;
}

/** 把历史行按时间分桶聚合为最多 maxPoints 个点，并识别高压力时段。 */
export function summarizeMemoryHistory(
  rows: readonly MemoryRow[],
  hours: number,
  maxPoints = 240,
): MemoryHistory {
  const sorted = [...rows].sort((a, b) => a.at - b.at);
  if (sorted.length === 0) {
    return {
      hours,
      points: [],
      stats: { avgUsedPercent: 0, maxUsedPercent: 0, minAvailableBytes: 0, maxSwapUsedPercent: 0 },
      pressureEvents: [],
    };
  }
  const bucketCount = Math.min(sorted.length, Math.max(1, maxPoints));
  const start = sorted[0]!.at;
  const span = Math.max(1, sorted[sorted.length - 1]!.at - start);
  const bucketMs = span / bucketCount;
  const buckets = new Map<number, MemoryRow[]>();
  for (const row of sorted) {
    const idx = Math.min(bucketCount - 1, Math.floor((row.at - start) / bucketMs));
    const key = start + idx * bucketMs;
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const points: MemoryHistoryPoint[] = [];
  for (const [t, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const usedAvg = list.reduce((s, r) => s + r.usedPercent, 0) / list.length;
    const usedMax = Math.max(...list.map((r) => r.usedPercent));
    const availableMin = Math.min(...list.map((r) => r.available));
    const psiValues = list.map((r) => r.psiSome10).filter((v): v is number => v !== null);
    points.push({
      t: Math.round(t),
      usedPercentAvg: Math.round(usedAvg * 10) / 10,
      usedPercentMax: Math.round(usedMax * 10) / 10,
      availableBytesMin: availableMin,
      psiSome10Max: psiValues.length ? Math.max(...psiValues) : null,
      samples: list.length,
    });
  }
  let maxSwapUse = 0;
  for (const r of sorted) {
    if (r.swapTotal > 0) {
      maxSwapUse = Math.max(maxSwapUse, ((r.swapTotal - r.swapFree) / r.swapTotal) * 100);
    }
  }
  const avgUsed = points.reduce((s, p) => s + p.usedPercentAvg, 0) / points.length;
  const pressureEvents = points
    .filter((p) => p.usedPercentMax >= 90 || (p.psiSome10Max !== null && p.psiSome10Max >= 10))
    .map((p) => ({ t: p.t, usedPercentMax: p.usedPercentMax, psiSome10Max: p.psiSome10Max }));
  return {
    hours,
    points,
    stats: {
      avgUsedPercent: Math.round(avgUsed * 10) / 10,
      maxUsedPercent: Math.max(...points.map((p) => p.usedPercentMax)),
      minAvailableBytes: Math.min(...points.map((p) => p.availableBytesMin)),
      maxSwapUsedPercent: Math.round(maxSwapUse * 10) / 10,
    },
    pressureEvents,
  };
}

export function memoryHistory(
  db: DatabaseSync,
  opts: { hours?: number; maxPoints?: number } = {},
  now = Date.now(),
): MemoryHistory {
  const hours = Math.min(24 * 30, Math.max(1, Math.round(opts.hours ?? 24)));
  const maxPoints = Math.min(2000, Math.max(10, Math.round(opts.maxPoints ?? 240)));
  const since = now - hours * 3600_000;
  const rows = (
    db
      .prepare(
        `SELECT sampled_at AS at, available, swap_total AS swapTotal, swap_free AS swapFree, psi_some10 AS psiSome10, used_percent AS usedPercent
           FROM memory_sample WHERE sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at ASC`,
      )
      .all(since, now) as unknown as MemoryRow[]
  ).map((row) => ({
    at: Number(row.at),
    available: Number(row.available),
    swapTotal: Number(row.swapTotal),
    swapFree: Number(row.swapFree),
    psiSome10: row.psiSome10 === null ? null : Number(row.psiSome10),
    usedPercent: Number(row.usedPercent),
  }));
  return summarizeMemoryHistory(rows, hours, maxPoints);
}
