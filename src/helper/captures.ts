import { spawn } from "node:child_process";
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { config } from "../core/config.ts";
import {
  buildCaptureFilter,
  policyFilePath,
  policyFromArgs,
  readCapturePolicy,
  validateCaptureRequest,
  type CaptureProto,
} from "../modules/network/capture-policy.ts";

/**
 * 抓包相关的特权内部动作（由 root 助手执行）：
 *   network.startCapture / network.stopCapture / network.setCapturePolicy
 *
 * 抓包策略（captureDir/policy.json，缺省用内置默认策略）是硬护栏：
 *   策略允许范围内抓包是普通操作（auto，立即启动）；修改策略是高风险动作（approval）。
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
    // 父目录（如 /var/lib/sysmgr）需可穿越，属主用户才能读到 captures 目录
    try {
      chmodSync(dirname(config.captureDir), 0o755);
    } catch {
      // 忽略
    }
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
  const proto = String(args.proto) as CaptureProto;
  const host = typeof args.host === "string" && args.host ? args.host : undefined;
  const port = typeof args.port === "number" ? args.port : undefined;
  const durationSec = Number(args.durationSec);

  ensureCaptureDir();
  const policy = readCapturePolicy(config.captureDir);
  // 助手侧独立再校验一次（不信任调用方）
  const policyError = validateCaptureRequest(
    { iface, proto, host, port, durationSec, maxPackets: typeof args.maxPackets === "number" ? args.maxPackets : undefined },
    policy,
  );
  if (policyError) return fail(policyError);
  const maxPackets = typeof args.maxPackets === "number" ? args.maxPackets : policy.maxPacketsCap;
  const filter = buildCaptureFilter({ proto, host, port });
  const snaplen = policy.snaplen > 0 ? policy.snaplen : 0;

  const pidFile = join(config.captureDir, `${id}.pid`);
  const metaFile = join(config.captureDir, `${id}.json`);
  const file = join(config.captureDir, `${id}.pcap`);

  if (existsSync(pidFile)) {
    const oldPid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(oldPid) && pidAlive(oldPid)) return fail("该抓包已在进行中");
    try {
      unlinkSync(pidFile);
    } catch {
      // 忽略
    }
  }
  if (existsSync(file)) return fail("同名抓包文件已存在");

  const binary = config.tcpdump;
  if (!existsSync(binary)) return fail(`找不到 tcpdump：${binary}`);

  // -Z root：保持 root 身份写输出文件（tcpdump 默认会降低到 tcpdump 用户，进不了属主 700 的抓包目录）
  const argv = [
    "-s",
    "INT",
    String(durationSec),
    binary,
    "-Z",
    "root",
    "-i",
    iface,
    "-s",
    String(snaplen),
    "-U",
    "-nn",
    "-w",
    file,
  ];
  argv.push("-c", String(maxPackets));
  if (filter) argv.push(filter);

  try {
    writeFileSync(
      metaFile,
      JSON.stringify({
        id,
        iface,
        proto,
        host: host ?? null,
        port: port ?? null,
        filter,
        snaplen,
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
  return ok(JSON.stringify({ id, pid: child.pid, file, filter, snaplen, maxPackets, durationSec }));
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

function setCapturePolicy(args: Record<string, unknown>): InternalReply {
  ensureCaptureDir();
  const policy = policyFromArgs(args);
  if (typeof policy === "string") return fail(policy);
  const file = policyFilePath(config.captureDir);
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(policy, null, 2)}\n`, { mode: 0o644 });
    renameSync(tmp, file);
  } catch (error) {
    return fail(`写入抓包策略失败：${(error as Error).message}`);
  }
  return ok(JSON.stringify(policy));
}

/** 执行内部动作；未知动作返回错误。 */
export async function runInternalAction(
  action: string,
  args: Record<string, unknown>,
): Promise<InternalReply> {
  if (action === "network.startCapture") return startCapture(args);
  if (action === "network.stopCapture") return stopCapture(args);
  if (action === "network.setCapturePolicy") return setCapturePolicy(args);
  return fail(`未知内部动作：${action}`);
}

export function internalActionIds(): string[] {
  return ["network.startCapture", "network.stopCapture", "network.setCapturePolicy"];
}
