import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

/**
 * 特权助手的端到端测试：**真的**把 `src/helper/agent.ts` 作为子进程跑起来，
 * 通过 unix socket 发请求，验证：
 * - 白名单动作能执行（外部程序被替换为假脚本，回显 argv）；
 * - 未登记的动作 / 非法参数 / 畸形 JSON 被拒绝；
 * - 超大请求被拒绝。
 *
 * 因为 `config` 在 import 时读取环境变量，所以必须先设 env 再动态 import。
 */

const dir = mkdtempSync(join(tmpdir(), "sysmgr-agent-"));
const socketPath = join(dir, "agent.sock");
const fakeSystemctl = join(dir, "fake-systemctl.sh");
writeFileSync(fakeSystemctl, '#!/bin/sh\necho "FAKE-SYSTEMCTL $*"\nexit 0\n', { mode: 0o755 });

process.env.SYSMGR_AGENT_SOCKET = socketPath;
process.env.SYSMGR_SYSTEMCTL = fakeSystemctl;

const projectRoot = resolve(import.meta.dirname, "..");
const child = spawn(process.execPath, ["src/helper/agent.ts"], {
  cwd: projectRoot,
  env: process.env,
  stdio: ["ignore", "pipe", "pipe"],
});
let childLog = "";
child.stdout.on("data", (chunk) => (childLog += String(chunk)));
child.stderr.on("data", (chunk) => (childLog += String(chunk)));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// 等 socket 出现（比固定 sleep 稳）
for (let i = 0; i < 120 && !existsSync(socketPath); i += 1) await sleep(50);

const { callAgent, agentAvailable, agentSocket } = await import("../src/core/privileged.ts");

after(() => {
  child.kill("SIGTERM");
  rmSync(dir, { recursive: true, force: true });
});

/** 绕过客户端，直接向 socket 写原文（测试协议层）。 */
function rawRequest(text: string, timeoutMs = 5_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let buffer = "";
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error("raw 请求超时"));
    });
    socket.on("connect", () => socket.write(text));
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      socket.destroy();
      resolve(buffer.slice(0, end));
    });
    socket.on("error", reject);
  });
}

test("助手已就绪：socket 存在且被视为可用", () => {
  assert.ok(existsSync(socketPath), `socket 未创建：${socketPath}\n子进程输出：\n${childLog}`);
  assert.equal(agentSocket(), socketPath);
  assert.equal(agentAvailable(), true);
});

test("白名单动作：services.restart 被翻译成 argv 并执行", async () => {
  const reply = await callAgent({ action: "services.restart", args: { unit: "foo.service" } });
  assert.equal(reply.ok, true);
  assert.equal(reply.code, 0);
  assert.equal(reply.stdout.trim(), "FAKE-SYSTEMCTL restart --no-block --no-pager --no-ask-password foo.service");
  assert.equal(reply.error, undefined);
});

test("白名单动作：enable 不带 --no-block", async () => {
  const reply = await callAgent({ action: "services.enable", args: { unit: "bar.timer" } });
  assert.equal(reply.ok, true);
  assert.equal(reply.stdout.trim(), "FAKE-SYSTEMCTL enable --no-pager --no-ask-password bar.timer");
});

test("未登记的动作被拒绝（绝不执行任意命令）", async () => {
  for (const action of ["exec", "shell", "services.rm", "packages.install"]) {
    const reply = await callAgent({ action, args: { unit: "foo.service" } });
    assert.equal(reply.ok, false, action);
    assert.match(String(reply.error), /未知动作/, action);
    assert.equal(reply.stdout, "");
  }
});

test("非法单元名被拒绝（调用方不可信）", async () => {
  for (const unit of ["../../etc/passwd", "-rf.service", "foo bar.service", "foo.service; id"]) {
    const reply = await callAgent({ action: "services.restart", args: { unit } });
    assert.equal(reply.ok, false, unit);
    assert.match(String(reply.error), /非法单元名/, unit);
  }
  // 缺 unit 参数同样拒绝
  const missing = await callAgent({ action: "services.restart", args: {} });
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /非法单元名/);
});

test("协议层：畸形 JSON / 非对象 / 缺 action 都返回结构化错误，不崩溃", async () => {
  const cases: Array<[string, RegExp]> = [
    ["not json\n", /不是合法 JSON/],
    ["[1,2,3]\n", /必须是 JSON 对象/],
    ['{"args":{}}\n', /缺少 action/],
    ['{"action":"services.start","args":[]}\n', /args 必须是 JSON 对象/],
  ];
  for (const [payload, expected] of cases) {
    const line = await rawRequest(payload);
    const reply = JSON.parse(line) as { ok: boolean; error: string };
    assert.equal(reply.ok, false, payload);
    assert.match(reply.error, expected, payload);
  }

  // 拒绝之后助手仍然可用（不是"崩了就退出"）
  const stillAlive = await callAgent({ action: "services.start", args: { unit: "foo.service" } });
  assert.equal(stillAlive.ok, true);
});

test("协议层：超大请求被拒绝", async () => {
  const line = await rawRequest(`{"action":"services.start","pad":"${"x".repeat(70_000)}"}`);
  const reply = JSON.parse(line) as { ok: boolean; error: string };
  assert.equal(reply.ok, false);
  assert.match(reply.error, /请求过大/);
});
