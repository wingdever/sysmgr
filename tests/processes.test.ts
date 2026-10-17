import assert from "node:assert/strict";
import { test } from "node:test";
import { matchPath } from "../src/core/router.ts";
import {
  ancestryOf,
  assembleProcess,
  buildStats,
  childrenOf,
  knownDescription,
  listProcesses,
  parseStat,
  parseStatus,
  portsFor,
  processDetail,
  stateLabel,
  summaryItems,
} from "../src/modules/processes/model.ts";
import { processesRoutes } from "../src/modules/processes/routes.ts";
import type { PortEntry } from "../src/modules/ports/types.ts";
import type { ProcessInfo } from "../src/modules/processes/types.ts";

// ---------------------------------------------------------------------------
// parseStat：comm 里的空格 / 括号不能把字段切错
// ---------------------------------------------------------------------------

// 真实 stat 的形状：`PID (comm) STATE PPID …`，comm 用括号包着、可含空格与括号。
const STAT_SAMPLE =
  "42 (Web Content) S 1 42 42 0 -1 4194624 1234 0 0 0 250 50 0 0 20 0 7 0 987654 123456 789 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0";

test("parseStat：按最后一个 ) 切开，字段索引正确", () => {
  const parsed = parseStat(STAT_SAMPLE);
  assert.ok(parsed);
  assert.equal(parsed.pid, 42);
  assert.equal(parsed.name, "Web Content"); // 含空格也不切错
  assert.equal(parsed.state, "S");
  assert.equal(parsed.ppid, 1);
  assert.equal(parsed.utimeTicks, 250);
  assert.equal(parsed.stimeTicks, 50);
  assert.equal(parsed.threads, 7);
  assert.equal(parsed.startTicks, 987654);
});

test("parseStat：comm 自身含括号也对", () => {
  const parsed = parseStat("7 ((node) foo) R 1 7 7 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0");
  assert.ok(parsed);
  assert.equal(parsed.pid, 7);
  assert.equal(parsed.name, "(node) foo");
  assert.equal(parsed.state, "R");
  assert.equal(parsed.startTicks, 100);
});

test("parseStat：坏输入返回 null，不抛", () => {
  assert.equal(parseStat(""), null);
  assert.equal(parseStat("garbage without parens"), null);
  assert.equal(parseStat("(no pid) S 0"), null);
  assert.equal(parseStat("12 (x)"), null); // 没有 state
});

// ---------------------------------------------------------------------------
// parseStatus
// ---------------------------------------------------------------------------

const STATUS_SAMPLE = [
  "Name:\tWeb Content",
  "Umask:\t0022",
  "State:\tS (sleeping)",
  "Tgid:\t42",
  "Pid:\t42",
  "PPid:\t1",
  "Uid:\t1000\t1000\t1000\t1000",
  "Gid:\t1000\t1000\t1000\t1000",
  "VmSize:\t  120000 kB",
  "VmRSS:\t    1024 kB",
  "Threads:\t7",
].join("\n");

test("parseStatus：uid / 内存（kB→字节）/ 线程数", () => {
  const status = parseStatus(STATUS_SAMPLE);
  assert.equal(status.name, "Web Content");
  assert.equal(status.uid, 1000);
  assert.equal(status.vszBytes, 120000 * 1024);
  assert.equal(status.rssBytes, 1024 * 1024);
  assert.equal(status.threads, 7);
});

test("parseStatus：缺字段时为 null（内核线程没有 VmRSS）", () => {
  const status = parseStatus("Name:\tkworker/0:1\nState:\tI (idle)\nUid:\t0\t0\t0\t0\n");
  assert.equal(status.uid, 0);
  assert.equal(status.rssBytes, null);
  assert.equal(status.vszBytes, null);
  assert.equal(status.threads, null);
  assert.equal(parseStatus("").name, null);
});

test("stateLabel：认识的字母给中文，不认识的照原样", () => {
  assert.equal(stateLabel("R"), "运行");
  assert.equal(stateLabel("Z"), "僵尸");
  assert.equal(stateLabel("?"), "?");
});

// ---------------------------------------------------------------------------
// knownDescription：只给 PID 1 systemd / PID 2 kthreadd 写死说明
// ---------------------------------------------------------------------------

test("knownDescription：PID 1 systemd / PID 2 kthreadd 命中", () => {
  const init = knownDescription(1, "systemd");
  assert.ok(init && init.includes("用户空间") && init.includes("init"));
  const kthreadd = knownDescription(2, "kthreadd");
  assert.ok(kthreadd && kthreadd.includes("内核线程") && kthreadd.includes("create_kthread"));
});

test("knownDescription：pid 与 comm 必须同时对上，否则不作声张", () => {
  assert.equal(knownDescription(1, "bash"), null); // 容器里 PID 1 可能不是 systemd
  assert.equal(knownDescription(2, "systemd"), null);
  assert.equal(knownDescription(3, "kthreadd"), null);
  assert.equal(knownDescription(999, "node"), null);
});

test("assembleProcess：列表里的说明恒为 null（只在详情填）", () => {
  const item = build({ cmdline: "" });
  assert.equal(item.desc, null);
});

// ---------------------------------------------------------------------------
// assembleProcess：CPU% / 内存% / 已运行 / 内核线程
// ---------------------------------------------------------------------------

function build(over = {}) {
  const stat = parseStat(STAT_SAMPLE)!;
  const status = parseStatus(STATUS_SAMPLE);
  return assembleProcess({
    stat,
    status,
    cmdline: "node server.js",
    user: "wing",
    uid: 1000,
    memTotalBytes: 104_857_600, // 100 MiB
    clkTick: 100,
    uptimeSec: 1000,
    nowMs: 1_700_000_000_000,
    ...over,
  });
}

test("assembleProcess：CPU% 是生命周期平均（消耗 CPU 秒 / 已运行秒）", () => {
  const item = build();
  // (250+50)/100 = 3s CPU；startTicks 987654/100 = 9876.54s —— 但 uptime 只有 1000s，
  // 这里会得到 elapsed=0 → cpu% 0。改用更真实的 startTicks。
  const realistic = build({
    stat: { ...parseStat(STAT_SAMPLE)!, startTicks: 50_000 },
  });
  // elapsed = 1000 - 500 = 500s；cpu = 3/500 = 0.6%
  assert.equal(realistic.elapsedSec, 500);
  assert.ok(Math.abs(realistic.cpuPercent - 0.6) < 1e-9, `期望 0.6，实得 ${realistic.cpuPercent}`);
  assert.equal(item.elapsedSec, 0); // startTicks 超过 uptime 时夹到 0，不出现负数
  assert.equal(item.cpuPercent, 0);
});

test("assembleProcess：内存百分比、命令展示、内核线程判定", () => {
  const item = build({ stat: { ...parseStat(STAT_SAMPLE)!, startTicks: 50_000 } });
  assert.equal(item.rssBytes, 1_048_576);
  assert.equal(item.memPercent, 1); // 1 MiB / 100 MiB
  assert.equal(item.command, "node server.js");
  assert.equal(item.kernelThread, false);
  assert.equal(item.startedAtMs, 1_700_000_000_000 - 500 * 1000);

  const kernel = build({ cmdline: "", status: parseStatus("Name:\tkworker/0:1\nUid:\t0\t0\t0\t0\n") });
  assert.equal(kernel.kernelThread, true);
  assert.equal(kernel.command, "[Web Content]"); // 无 cmdline 退化成 [comm]

  const zombie = build({ cmdline: "", stat: { ...parseStat(STAT_SAMPLE)!, state: "Z" } });
  assert.equal(zombie.kernelThread, false); // 僵尸没 cmdline，但不是内核线程
});

// ---------------------------------------------------------------------------
// buildStats：计数与排行
// ---------------------------------------------------------------------------

function fake(over: Partial<ProcessInfo>): ProcessInfo {
  return {
    pid: 1,
    ppid: 0,
    name: "x",
    uid: 0,
    user: "root",
    state: "S",
    stateLabel: "睡眠",
    cpuPercent: 0,
    memPercent: 0,
    rssBytes: 0,
    vszBytes: 0,
    threads: 1,
    startedAtMs: 0,
    elapsedSec: 1,
    desc: null,
    exe: null,
    cwd: null,
    cmdline: "x",
    command: "x",
    kernelThread: false,
    ...over,
  };
}

test("buildStats：状态计数、去重 uid、内核对、排行", () => {
  const items = [
    fake({ pid: 1, state: "S", uid: 0, rssBytes: 100, cpuPercent: 0 }),
    fake({ pid: 2, state: "R", uid: 1000, rssBytes: 900, cpuPercent: 12.5 }),
    fake({ pid: 3, state: "R", uid: 1000, rssBytes: 50, cpuPercent: 3 }),
    fake({ pid: 4, state: "Z", uid: 1000 }),
    fake({ pid: 5, state: "D", uid: 0, kernelThread: true, rssBytes: 500 }),
  ];
  const { stats, topCpu, topMem } = buildStats(items);
  assert.equal(stats.total, 5);
  assert.equal(stats.running, 2);
  assert.equal(stats.sleeping, 1);
  assert.equal(stats.zombie, 1);
  assert.equal(stats.uninterruptible, 1);
  assert.equal(stats.kernelThreads, 1);
  assert.equal(stats.users, 2);
  assert.deepEqual([topCpu?.pid, topCpu?.value], [2, 12.5]);
  assert.deepEqual([topMem?.pid, topMem?.value], [2, 900]);
});

test("buildStats：全闲时不给 '最吃 CPU'（避免显示 0% 的噪音）", () => {
  const { topCpu } = buildStats([fake({ pid: 1 })]);
  assert.equal(topCpu, null);
});

// ---------------------------------------------------------------------------
// 父子关系 + 端口匹配
// ---------------------------------------------------------------------------

test("ancestryOf：从父到 init，防环、限深", () => {
  const byPid = new Map([
    [1, fake({ pid: 1, ppid: 0, name: "systemd" })],
    [10, fake({ pid: 10, ppid: 1, name: "bash" })],
    [20, fake({ pid: 20, ppid: 10, name: "node" })],
  ]);
  const chain = ancestryOf(20, byPid);
  assert.deepEqual(chain.map((r) => r.pid), [10, 1]);
  assert.equal(chain[0]?.relation, "parent");
  assert.deepEqual(ancestryOf(1, byPid), []);

  // 环（不该出现，但也不能死循环）
  const cyclic = new Map([
    [1, fake({ pid: 1, ppid: 2 })],
    [2, fake({ pid: 2, ppid: 1 })],
  ]);
  assert.ok(ancestryOf(1, cyclic).length <= 1);
});

test("childrenOf：直接子进程，按 pid 升序", () => {
  const items = [
    fake({ pid: 30, ppid: 10 }),
    fake({ pid: 10, ppid: 1 }),
    fake({ pid: 20, ppid: 10 }),
  ];
  assert.deepEqual(childrenOf(10, items).map((r) => r.pid), [20, 30]);
  assert.equal(childrenOf(10, items)[0]?.relation, "child");
});

test("portsFor：按 pid 匹配监听端口", () => {
  const entries: PortEntry[] = [
    {
      protocol: "tcp",
      state: "LISTEN",
      address: "127.0.0.1",
      port: 5180,
      peer: "0.0.0.0:*",
      scope: "loopback",
      processes: [{ name: "node", pid: 964152, fd: 24 }],
    },
    {
      protocol: "tcp",
      state: "LISTEN",
      address: "0.0.0.0",
      port: 22,
      peer: "0.0.0.0:*",
      scope: "any",
      processes: [{ name: "sshd", pid: 800, fd: 3 }],
    },
  ];
  assert.deepEqual(portsFor(964152, entries), [{ port: 5180, protocol: "tcp", scope: "loopback" }]);
  assert.deepEqual(portsFor(999, entries), []);
});

// ---------------------------------------------------------------------------
// 路由：只读 + 入参校验
// ---------------------------------------------------------------------------

async function call(method: string, fullPath: string) {
  const url = new URL(`http://localhost${fullPath}`);
  for (const route of processesRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, url.pathname);
    if (params) return await route.handler({ url, params } as never);
  }
  throw new Error(`无匹配路由：${method} ${fullPath}`);
}

test("processes 路由段数互不遮蔽", () => {
  assert.deepEqual(
    processesRoutes.map((r) => r.path),
    ["/api/processes/list", "/api/processes/item"],
  );
});

test("GET /api/processes/item：pid 校验（空 / 非数 / 0 / 负 / 越界）", async () => {
  assert.equal((await call("GET", "/api/processes/item")).status, 400);
  assert.equal((await call("GET", "/api/processes/item?pid=abc")).status, 400);
  assert.equal((await call("GET", "/api/processes/item?pid=0")).status, 400);
  assert.equal((await call("GET", "/api/processes/item?pid=-5")).status, 400);
  assert.equal((await call("GET", "/api/processes/item?pid=1.5")).status, 400);
  assert.equal((await call("GET", "/api/processes/item?pid=4194305")).status, 400);
});

test("GET /api/processes/item：不存在的 pid → 404", async () => {
  const result = await call("GET", "/api/processes/item?pid=4194304");
  assert.equal(result.status, 404);
});

// ---------------------------------------------------------------------------
// 实时接线（本机就能跑：读一次 /proc）
// ---------------------------------------------------------------------------

test("listProcesses：至少包含 init（pid 1），统计自洽", async () => {
  const snapshot = await listProcesses();
  assert.ok(snapshot.items.length > 3, "本机总有若干进程");
  assert.ok(snapshot.items.some((item) => item.pid === 1), "pid 1 必须在");
  assert.equal(snapshot.stats.total, snapshot.items.length);
  assert.equal(
    snapshot.stats.running + snapshot.stats.sleeping + snapshot.stats.zombie + snapshot.stats.uninterruptible,
    snapshot.items.filter((i) => ["R", "S", "Z", "D"].includes(i.state)).length,
  );
  assert.ok(snapshot.items.every((item) => item.cpuPercent >= 0 && item.memPercent >= 0));
  assert.ok(snapshot.host.memTotalBytes > 0);
});

test("processDetail：能拿到自己的详情（含 cwd）", async () => {
  const detail = await processDetail(process.pid);
  assert.ok(detail, "本进程必须存在");
  assert.equal(detail.item.pid, process.pid);
  assert.ok(detail.item.cmdline.length > 0);
  assert.ok(detail.item.cwd, "普通进程应能读到 cwd");
  assert.equal(detail.item.desc, null); // 我们自己的进程不是已知特殊进程
  assert.deepEqual(detail.children, []); // 测试进程没有子进程
});

test("processDetail：PID 1 若确实是 systemd，则带上说明", async () => {
  const detail = await processDetail(1);
  assert.ok(detail, "PID 1 必须存在");
  if (detail.item.name === "systemd") {
    assert.ok(detail.item.desc && detail.item.desc.includes("用户空间"));
  } else {
    assert.equal(detail.item.desc, null);
  }
});

test("summaryItems：贡献一张概览卡", async () => {
  const items = await summaryItems();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.label, "进程");
});
