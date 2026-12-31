import { spawn } from "node:child_process";
import {
  chownSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { config } from "../core/config.ts";

/**
 * 抓包相关的特权内部动作（由 root 助手执行）：
 *   network.startCapture / network.stopCapture
 *
 * 不在前台等待 tcpdump 结束：start 立即返回，tcpdump 作为独立进程在后台写 pcap，
 * 用 `timeout -s INT <durationSec>` 兜底到时自动收尾；pid 写入 <id>.pid，供停止与状态判定。
 */

export interface InternalReply {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  error?: string;
}

function ok(stdout = ""): InternalReply {
  return { ok: true, code: 0, stdout, stderr: "" };
}
function fail(error: string): InternalReply {
  return { ok: false, code: 1, stdout: "", stderr: error, error };
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function ensureCaptureDir(): void {
  mkdirSync(config.captureDir, { recursive: true, mode: 0o700 });
  if (process.getuid?.() === 0) {
    try {
      const owner = statSync(config.ownerHome);
      chownSync(config.captureDir, owner.uid, owner.gid);
    } catch {
      // 兜底：家目录不可读时忽略
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function startCapture(args: Record<string, unknown>): InternalReply {
  const id = String(args.id);
  const iface = String(args.iface);
  const filter = typeof args.filter === "string" ? args.filter.trim() : "";
  const durationSec = Number(args.durationSec);
  const maxPackets = typeof args.maxPackets === "number" ? args.maxPackets : null;

  ensureCaptureDir();
  const pidFile = join(config.captureDir, `${id}.pid`);
  const metaFile = join(config.captureDir, `${id}.json`);
  const file = join(config.captureDir, `${id}.pcap`);

  if (existsSync(pidFile)) {
    const oldPid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(oldPid) && pidAlive(oldPid)) return fail("该抓包已在进行中");
  }
  if (existsSync(file)) return fail("同名抓包文件已存在");

  const binary = config.tcpdump;
  if (!existsSync(binary)) return fail(`找不到 tcpdump：${binary}`);

  const argv = [
    "-s",
    "INT",
    String(durationSec),
    binary,
    "-i",
    iface,
    "-s",
    "0",
    "-U",
    "-nn",
    "-w",
    file,
  ];
  if (maxPackets !== null) argv.push("-c", String(maxPackets));
  if (filter) argv.push(filter);

  try {
    writeFileSync(
      metaFile,
      JSON.stringify({
        id,
        iface,
        filter,
        durationSec,
        maxPackets,
        startedAt: Date.now(),
      }),
      { mode: 0o644 },
    );
  } catch (error) {
    return fail(`写入抓包元数据失败：${(error as Error).message}`);
  }

  // 让 tcpdump 产出的 pcap 对属主可读（默认 644），不继承助手的 0077 umask
  const previousUmask = process.umask(0o022);
  let child;
  try {
    child = spawn(config.timeoutBin, argv, { detached: true, stdio: "ignore" });
  } catch (error) {
    process.umask(previousUmask);
    return fail(`启动抓包失败：${(error as Error).message}`);
  }
  process.umask(previousUmask);
  child.unref();
  if (!child.pid) return fail("启动抓包失败：没有进程 id");
  writeFileSync(pidFile, `${child.pid}\n`, { mode: 0o644 });
  return ok(JSON.stringify({ id, pid: child.pid, file }));
}

async function stopCapture(args: Record<string, unknown>): Promise<InternalReply> {
  const id = String(args.id);
  const pidFile = join(config.captureDir, `${id}.pid`);
  let pid: number;
  try {
    pid = Number(readFileSync(pidFile, "utf8").trim());
  } catch {
    return ok(JSON.stringify({ id, stopped: false, reason: "not running" }));
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    try {
      unlinkSync(pidFile);
    } catch {
      // 忽略
    }
    return ok(JSON.stringify({ id, stopped: false, reason: "invalid pid" }));
  }
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        process.kill(pid, signal);
      } catch {
        // 已退出
      }
    }
  };
  signalGroup("SIGINT");
  await sleep(500);
  if (pidAlive(pid)) {
    signalGroup("SIGTERM");
    await sleep(300);
  }
  try {
    unlinkSync(pidFile);
  } catch {
    // 忽略
  }
  return ok(JSON.stringify({ id, stopped: true }));
}

/** 执行内部动作；未知动作返回错误。 */
export async function runInternalAction(
  action: string,
  args: Record<string, unknown>,
): Promise<InternalReply> {
  if (action === "network.startCapture") return startCapture(args);
  if (action === "network.stopCapture") return stopCapture(args);
  return fail(`未知内部动作：${action}`);
}

export function internalActionIds(): string[] {
  return ["network.startCapture", "network.stopCapture"];
}
