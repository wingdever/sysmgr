import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aggregateApps,
  computeCpuByPid,
  markHeavyApps,
  parseCgroupUnit,
} from "../src/modules/resources/model.ts";

test("computeCpuByPid：两次 ticks 差分算瞬时 CPU%", () => {
  const prev = new Map([[1, 100], [2, 50]]);
  const curr = new Map([[1, 200], [2, 50], [3, 10]]);
  // pid1: (200-100)/100/1s = 100%；pid2: 0%；pid3 新进程无 prev 不计算
  const cpu = computeCpuByPid(prev, curr, 1, 100);
  assert.equal(cpu.get(1), 100);
  assert.equal(cpu.get(2), 0);
  assert.equal(cpu.has(3), false);
});

test("parseCgroupUnit：提取 systemd 单元与 scope", () => {
  assert.deepEqual(
    parseCgroupUnit("0::/system.slice/nginx.service\n"),
    { unit: "nginx.service", scope: "system" },
  );
  assert.deepEqual(
    parseCgroupUnit("0::/user.slice/user-1001.slice/user@1001.service/app.slice/codebuddy-service.service\n"),
    { unit: "codebuddy-service.service", scope: "user" },
  );
  // 只有 session scope 不归为应用单元
  assert.equal(parseCgroupUnit("0::/user.slice/user-1001.slice/session-5.scope\n"), null);
  assert.equal(parseCgroupUnit("nonsense"), null);
});

test("aggregateApps：按单元优先聚合，无单元按进程名；汇总 CPU/内存/端口/时长", () => {
  const procs = [
    { pid: 10, name: "node", user: "agent", rssBytes: 1000, startedAtMs: 100, command: "node a" },
    { pid: 11, name: "node", user: "agent", rssBytes: 500, startedAtMs: 50, command: "node b" },
    { pid: 20, name: "hermes", user: "agent", rssBytes: 3000, startedAtMs: 200, command: "hermes run" },
    { pid: 30, name: "pgrep", user: "root", rssBytes: 10, startedAtMs: 300, command: "pgrep x" },
  ];
  const unitByPid = new Map([
    [10, { unit: "codebuddy-service.service", scope: "user" as const }],
    [11, { unit: "codebuddy-service.service", scope: "user" as const }],
  ]);
  const cpuByPid = new Map([[10, 12.5], [11, 2.5], [20, 80], [30, 0.2]]);
  const portsByPid = new Map([[20, ["tcp/8642@0.0.0.0"]]]);
  const apps = aggregateApps(procs, {
    cpuByPid,
    unitByPid,
    portsByPid,
    totalMemBytes: 100_000,
  });
  assert.equal(apps.length, 3);
  const cb = apps.find((a) => a.key === "codebuddy-service.service")!;
  assert.equal(cb.kind, "unit");
  assert.equal(cb.processCount, 2);
  assert.equal(cb.rssBytes, 1500);
  assert.equal(cb.cpuPercent, 15);
  assert.equal(cb.oldestStartedAt, 50);
  assert.equal(cb.memPercent, 1.5);
  assert.equal(cb.scope, "user");

  const hermes = apps.find((a) => a.key === "proc:hermes")!;
  assert.equal(hermes.kind, "process");
  assert.deepEqual(hermes.ports, ["tcp/8642@0.0.0.0"]);
  assert.equal(hermes.topProcess?.pid, 20);
  // 按 RSS 降序：hermes 3000 在最前
  assert.equal(apps[0]?.key, "proc:hermes");
});

test("markHeavyApps：按内存/CPU 阈值标记热点并排序", () => {
  const base = aggregateApps(
    [
      { pid: 1, name: "big", user: "a", rssBytes: 200 * 1024 * 1024, startedAtMs: 1, command: "big" },
      { pid: 2, name: "busy", user: "a", rssBytes: 10 * 1024 * 1024, startedAtMs: 1, command: "busy" },
      { pid: 3, name: "idle", user: "a", rssBytes: 5 * 1024 * 1024, startedAtMs: 1, command: "idle" },
    ],
    { cpuByPid: new Map([[1, 0.1], [2, 40], [3, 0.1]]), totalMemBytes: 1024 * 1024 * 1024 },
  );
  const { heavy } = markHeavyApps(base, { memMb: 100, cpuPct: 5 });
  assert.equal(heavy.length, 2);
  // CPU 高的排前面
  assert.equal(heavy[0]?.key, "proc:busy");
  assert.deepEqual(heavy[0]?.heavyReasons, ["cpu"]);
  assert.deepEqual(heavy[1]?.heavyReasons, ["mem"]);
  assert.equal(base.find((a) => a.key === "proc:idle")?.heavyReasons.length, 0);
});
