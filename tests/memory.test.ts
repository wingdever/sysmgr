import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import {
  insertMemorySample,
  memoryHistory,
  parseMeminfo,
  parsePsi,
  pruneMemorySamples,
  summarizeMemoryHistory,
} from "../src/modules/memory/model.ts";

test("parseMeminfo：kB 换算为字节，计数字段保持原值", () => {
  const info = parseMeminfo(
    ["MemTotal:        3899000 kB", "MemFree:          700000 kB", "MemAvailable:    2400000 kB", "Buffers:           50000 kB", "Cached:          1200000 kB", "SwapTotal:       2000000 kB", "SwapFree:        1500000 kB", "HugePages_Total:       0", "Hugepagesize:       2048 kB"].join("\n"),
  );
  assert.equal(info["MemTotal"], 3899000 * 1024);
  assert.equal(info["MemAvailable"], 2400000 * 1024);
  assert.equal(info["SwapTotal"], 2000000 * 1024);
  assert.equal(info["HugePages_Total"], 0);
  assert.equal(info["Hugepagesize"], 2048 * 1024);
});

test("parsePsi：解析 some / full 的 avg 与 total", () => {
  const psi = parsePsi(
    ["some avg10=1.50 avg60=0.80 avg300=0.30 total=123456", "full avg10=0.20 avg60=0.10 avg300=0.05 total=7890"].join("\n"),
  );
  assert.deepEqual(psi?.some, { avg10: 1.5, avg60: 0.8, avg300: 0.3, totalUs: 123456 });
  assert.equal(psi?.full.avg10, 0.2);
  assert.equal(parsePsi("garbage"), null);
});

test("内存历史：分桶聚合、压力事件与 swap 使用率", () => {
  const rows = [
    { at: 0, available: 50, swapTotal: 100, swapFree: 80, psiSome10: 0, usedPercent: 40 },
    { at: 1000, available: 20, swapTotal: 100, swapFree: 50, psiSome10: 12, usedPercent: 93 },
    { at: 2000, available: 15, swapTotal: 100, swapFree: 40, psiSome10: 15, usedPercent: 95 },
  ];
  const h = summarizeMemoryHistory(rows, 24, 10);
  assert.equal(h.points.length, 3);
  assert.equal(h.stats.maxUsedPercent, 95);
  assert.equal(h.stats.maxSwapUsedPercent, 60);
  assert.equal(h.stats.minAvailableBytes, 15);
  assert.equal(h.pressureEvents.length, 2);
  assert.ok(h.pressureEvents[0]!.psiSome10Max! >= 10);

  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  const base = 1_700_000_000_000;
  for (let i = 0; i < 3; i += 1) {
    insertMemorySample(db, {
      totalBytes: 1000, freeBytes: 100, availableBytes: 400 - i * 50, usedBytes: 600 + i * 50,
      usedPercent: 60 + i * 5, buffersBytes: 10, cachedBytes: 100, sreclaimableBytes: 20,
      shmemBytes: 0, slabBytes: 30, pageTablesBytes: 5, kernelStackBytes: 2, dirtyBytes: 0,
      writebackBytes: 0, swapTotalBytes: 500, swapFreeBytes: 400, swapUsedBytes: 100,
      swapUsedPercent: 20, commitLimitBytes: 0, committedAsBytes: 0, hugePagesTotal: 0,
      hugePagesFree: 0, hugePagesSizeBytes: 0, psi: null, pressure: "ok", topProcesses: [],
    } as never, base + i * 1000);
  }
  const history = memoryHistory(db, { hours: 24 }, base + 5000);
  assert.equal(history.points.length, 3);
  assert.ok(history.stats.maxUsedPercent >= 70);
  assert.equal(pruneMemorySamples(db, base + 1500), 2);
});
