import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { config } from "../core/config.ts";
import { run } from "../core/exec.ts";
import { parseAgentRequest, prepare } from "./actions.ts";
import { runInternalAction } from "./captures.ts";
import type { AgentReply } from "../core/privileged.ts";

/**
 * sysmgr 特权助手（root）。**整个项目里唯一以特权运行的组件。**
 *
 * 运行方式（二选一）：
 * 1. **socket 激活**（生产，见 deploy/sysmgr-agent.socket）：systemd 创建
 *    `/run/sysmgr/agent.sock` 并只在有连接时拉起本进程，监听 fd 落在 fd 3。
 *    socket 的属主/权限（0600 + 用户）由 systemd 保证 —— 因此**只有该用户能连**，
 *    我们无需自己实现鉴权（见 docs/services.md 关于 SO_PEERCRED 的说明）。
 * 2. **独立运行**（本地测试）：
 *    `SYSMGR_AGENT_SOCKET=/tmp/opencode/agent.sock node src/helper/agent.ts`
 *
 * 职责边界：只做"白名单动作 → argv → 执行 → 回结构化结果"，不含任何业务逻辑，
 * 也不碰数据库。企划与取舍见 docs/security.md §3。
 */

/** 单个请求体上限。 */
const MAX_REQUEST_BYTES = 64 * 1024;
/** 等待请求行的时长。 */
const READ_TIMEOUT_MS = 5_000;
/** 回传的 stdout/stderr 截断上限（安全事实类只读输出可能较长）。 */
const MAX_OUTPUT_BYTES = 256 * 1024;

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_BYTES) return text;
  return `${text.slice(0, MAX_OUTPUT_BYTES)}\n…（已截断，共 ${text.length} 字节）`;
}

function refusal(message: string): AgentReply {
  return { ok: false, code: 1, stdout: "", stderr: "", error: message };
}

function log(message: string): void {
  // 输出到 stdout：由 systemd 收进 journal（journalctl -u sysmgr-agent）。
  // 这不是"审计功能"（见 dev-status 决策 10），只是排查问题的操作日志。
  console.log(`${new Date().toISOString()} ${message}`);
}

// ---------------------------------------------------------------------------
// 全局串行化：两个写操作并发往往互相干扰（pacman 有 db.lck，systemd 作业也会排队）
// ---------------------------------------------------------------------------
let queue: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

// ---------------------------------------------------------------------------
// 请求处理
// ---------------------------------------------------------------------------
async function handleLine(line: string): Promise<AgentReply> {
  const request = parseAgentRequest(line);
  if (typeof request === "string") {
    log(`拒绝请求：${request}`);
    return refusal(request);
  }

  const prepared = prepare(request);
  if (typeof prepared === "string") {
    log(`拒绝动作 action=${request.action}：${prepared}`);
    return refusal(prepared);
  }

  return serialize(async () => {
    const started = Date.now();
    if ("internal" in prepared) {
      const reply = await runInternalAction(prepared.action, prepared.args);
      const elapsed = Date.now() - started;
      log(`action=${request.action} (internal) args=${JSON.stringify(prepared.args)} code=${reply.code} ${elapsed}ms`);
      return {
        ok: reply.ok,
        code: reply.code,
        stdout: truncate(reply.stdout),
        stderr: truncate(reply.stderr),
        ...(reply.error ? { error: reply.error } : {}),
      };
    }
    const result = await run(prepared.bin, prepared.argv, {
      timeoutMs: prepared.timeoutMs,
      ...(prepared.env ? { env: prepared.env } : {}),
    });
    const elapsed = Date.now() - started;
    log(
      `action=${request.action} args=${JSON.stringify(request.args ?? {})} ` +
        `argv=${JSON.stringify(prepared.argv)} code=${result.code} ${elapsed}ms`,
    );
    return {
      ok: result.ok,
      code: result.code,
      stdout: truncate(result.stdout),
      stderr: truncate(result.stderr),
    };
  });
}

function writeReply(socket: Socket, reply: AgentReply): void {
  if (socket.destroyed) return;
  socket.end(`${JSON.stringify(reply)}\n`);
}

// ---------------------------------------------------------------------------
// 空闲退出：socket 激活模式下让特权进程平时不驻留（下次连接由 socket 单元再拉起）
// ---------------------------------------------------------------------------
let idleExitMs = 0;
let idleTimer: NodeJS.Timeout | null = null;

function armIdleExit(): void {
  if (idleExitMs <= 0) return;
  if (idleTimer) {
    idleTimer.refresh();
    return;
  }
  idleTimer = setTimeout(() => {
    log(`空闲超过 ${Math.round(idleExitMs / 1000)}s，退出（下次连接由 socket 激活拉起）`);
    process.exit(0);
  }, idleExitMs);
  idleTimer.unref();
}

function onConnection(socket: Socket): void {
  armIdleExit();
  socket.setEncoding("utf8");
  let buffer = "";
  let done = false;

  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    writeReply(socket, refusal("读取请求超时"));
  }, READ_TIMEOUT_MS);
  timer.unref();

  const fail = (message: string): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    writeReply(socket, refusal(message));
  };

  socket.on("data", (chunk: string) => {
    if (done) return;
    buffer += chunk;
    if (buffer.length > MAX_REQUEST_BYTES) {
      fail("请求过大");
      return;
    }
    const end = buffer.indexOf("\n");
    if (end < 0) return;
    done = true;
    clearTimeout(timer);
    const line = buffer.slice(0, end);
    handleLine(line)
      .then((reply) => writeReply(socket, reply))
      .catch((error: unknown) => writeReply(socket, refusal(String(error))))
      .finally(() => armIdleExit());
  });

  socket.on("error", () => socket.destroy());
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
function listenTarget(): { kind: "fd"; fd: number } | { kind: "path"; path: string } {
  const listenPid = Number(process.env.LISTEN_PID ?? 0);
  const listenFds = Number(process.env.LISTEN_FDS ?? 0);
  // systemd 会设置 LISTEN_PID=子进程 pid、LISTEN_FDS=1，并把 socket 放在 fd 3。
  if (listenFds > 0 && listenPid === process.pid) return { kind: "fd", fd: 3 };
  return { kind: "path", path: config.agentSocket };
}

function start(): void {
  const target = listenTarget();
  // 空闲退出：socket 激活时默认 5 分钟；独立运行（测试）默认不退出。
  const defaultIdle = target.kind === "fd" ? 300_000 : 0;
  idleExitMs = Number(process.env.SYSMGR_AGENT_IDLE_MS ?? defaultIdle);

  const server: Server = createServer(onConnection);

  server.on("error", (error) => {
    log(`监听失败：${String(error)}`);
    process.exit(1);
  });

  if (target.kind === "fd") {
    server.listen({ fd: target.fd }, () => log(`已就绪（socket 激活，fd ${target.fd}，uid ${process.getuid?.() ?? "?"}）`));
    return;
  }

  // 独立运行：自己创建 socket（仅具权限时可行）。
  try {
    mkdirSync(dirname(target.path), { recursive: true });
    rmSync(target.path, { force: true });
  } catch (error) {
    log(`无法准备 socket 目录：${String(error)}`);
    process.exit(1);
  }
  server.listen(target.path, () => {
    log(`已就绪（独立运行，${target.path}，uid ${process.getuid?.() ?? "?"}）`);
  });
}

process.on("uncaughtException", (error) => log(`未捕获异常：${String(error)}`));
process.on("unhandledRejection", (reason) => log(`未处理的 rejection：${String(reason)}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log(`收到 ${signal}，退出`);
    process.exit(0);
  });
}

start();
