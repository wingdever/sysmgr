import { readFileSync, statfsSync } from "node:fs";
import { cpus, freemem, hostname, loadavg, release, totalmem, uptime } from "node:os";
import type { DiskUsage, HostStats } from "./types.ts";

/**
 * 根分区使用情况（只读，无需 root）。
 * usedPercent 采用与 `df` 一致的口径：used / (used + 可用)，从而把 ext4 保留块排除在外。
 */
export function rootFsUsage(): DiskUsage {
  const stats = statfsSync("/");
  const total = stats.blocks * stats.bsize;
  const free = stats.bavail * stats.bsize; // 普通用户可用
  const used = total - stats.bfree * stats.bsize;
  const denom = used + free;
  return {
    totalBytes: total,
    usedBytes: used,
    freeBytes: free,
    usedPercent: denom > 0 ? (used / denom) * 100 : 0,
  };
}

function readOsRelease(): { id: string; pretty: string } {
  try {
    const text = readFileSync("/etc/os-release", "utf8");
    const id = /^ID=(.*)$/m.exec(text)?.[1]?.replace(/"/g, "") ?? "unknown";
    const pretty = /^PRETTY_NAME=(.*)$/m.exec(text)?.[1]?.replace(/"/g, "") ?? id;
    return { id, pretty };
  } catch {
    return { id: "unknown", pretty: "unknown" };
  }
}

/** core 级主机概览（不涉及任何子系统）。 */
export function hostStats(): HostStats {
  const load = loadavg();
  const total = totalmem();
  const free = freemem();
  return {
    hostname: hostname(),
    kernel: release(),
    distro: readOsRelease(),
    cpus: cpus().length,
    loadAvg: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
    mem: { total, free, used: total - free },
    uptimeSec: uptime(),
    disk: rootFsUsage(),
  };
}
