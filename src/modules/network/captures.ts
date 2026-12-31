import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { config } from "../../core/config.ts";

/**
 * 抓包产物（tcpdump 由 root 助手在后台启动并写入 captureDir）：
 *   <id>.json  元信息（iface / filter / durationSec / maxPackets / startedAt）
 *   <id>.pcap  抓到的原始数据包
 *   <id>.pid   运行中的 tcpdump pid
 * 文件是唯一真源，不入库；sysmgr（agent 用户）负责列出 / 下载 / 删除。
 */

export interface CaptureMeta {
  id: string;
  iface: string;
  proto?: string;
  host?: string | null;
  port?: number | null;
  filter?: string;
  snaplen?: number;
  durationSec: number;
  maxPackets: number | null;
  startedAt: number;
}

export interface CaptureInfo extends CaptureMeta {
  status: "running" | "finished" | "failed";
  pid: number | null;
  sizeBytes: number;
  finishedAt: number | null;
}

const CAPTURE_ID_RE = /^[a-z0-9][a-z0-9-]{5,63}$/;

export function isValidCaptureId(id: string): boolean {
  return CAPTURE_ID_RE.test(id);
}

/** 生成一个新的抓包 id（小写字母数字与连字符，6~64 字符）。 */
export function newCaptureId(now = Date.now()): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `cap-${now.toString(36)}-${rand}`;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readPid(id: string): number | null {
  try {
    const pid = Number(readFileSync(join(config.captureDir, `${id}.pid`), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** 列出抓包记录（从 captureDir 的元数据 + pid + pcap 推导当前状态）。 */
export function listCaptures(): CaptureInfo[] {
  let names: string[];
  try {
    names = readdirSync(config.captureDir);
  } catch {
    return [];
  }
  const items: CaptureInfo[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -".json".length);
    if (!isValidCaptureId(id)) continue;
    let meta: CaptureMeta;
    try {
      meta = JSON.parse(readFileSync(join(config.captureDir, name), "utf8")) as CaptureMeta;
    } catch {
      continue;
    }
    const pid = readPid(id);
    const alive = pid !== null && pidAlive(pid);
    let sizeBytes = 0;
    let finishedAt: number | null = null;
    const pcap = join(config.captureDir, `${id}.pcap`);
    try {
      const stats = statSync(pcap);
      sizeBytes = stats.size;
      finishedAt = Math.round(stats.mtimeMs);
    } catch {
      // 还没有 pcap 文件
    }
    items.push({
      ...meta,
      id,
      status: alive ? "running" : sizeBytes > 0 || existsSync(pcap) ? "finished" : "failed",
      pid: alive ? pid : null,
      sizeBytes,
      finishedAt: alive ? null : finishedAt,
    });
  }
  items.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return items;
}

/** 抓包文件路径（不存在或 id 非法返回 null）。 */
export function captureFile(id: string): string | null {
  if (!isValidCaptureId(id)) return null;
  const file = join(config.captureDir, `${id}.pcap`);
  return existsSync(file) ? file : null;
}

/** 删除一条抓包记录（运行中的拒绝删除）。 */
export function deleteCapture(id: string): { ok: boolean; error?: string } {
  if (!isValidCaptureId(id)) return { ok: false, error: "非法抓包 id" };
  const pid = readPid(id);
  if (pid !== null && pidAlive(pid)) {
    return { ok: false, error: "抓包仍在进行中，请先停止再删除" };
  }
  let removed = false;
  for (const suffix of [".pcap", ".json", ".pid"]) {
    try {
      unlinkSync(join(config.captureDir, `${id}${suffix}`));
      removed = true;
    } catch {
      // 不存在则忽略
    }
  }
  return removed ? { ok: true } : { ok: false, error: "抓包记录不存在" };
}
