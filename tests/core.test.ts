import assert from "node:assert/strict";
import { test } from "node:test";
import { humanBytes, parseHumanBytes } from "../src/core/format.ts";
import { isSafeArg, isValidPkgName } from "../src/core/exec.ts";
import { matchPath } from "../src/core/router.ts";
import { createRegistry } from "../src/core/registry.ts";
import { openDatabase } from "../src/core/db.ts";
import type { Module } from "../src/core/types.ts";

test("matchPath 支持参数字段", () => {
  assert.deepEqual(matchPath("/api/packages/info/:name", "/api/packages/info/zsh"), {
    name: "zsh",
  });
  assert.equal(matchPath("/api/packages/info/:name", "/api/health"), null);
  assert.deepEqual(matchPath("/api/health", "/api/health"), {});
});

test("isSafeArg / isValidPkgName 接受合法、拒绝危险", () => {
  for (const name of ["zsh", "python-pyalpm", "lib32-gcc-libs", "gtk2", "systemd-1:255-1"]) {
    assert.equal(isSafeArg(name), true, name);
  }
  assert.equal(isValidPkgName("--help"), false);
  assert.equal(isValidPkgName("a; rm -rf /"), false);
  assert.equal(isValidPkgName("a b"), false);
  assert.equal(isValidPkgName(""), false);
  assert.equal(isValidPkgName("../etc/passwd"), false);
});

test("humanBytes 与 parseHumanBytes 往返", () => {
  assert.equal(humanBytes(0), "0 B");
  assert.equal(humanBytes(1024), "1.0 KiB");
  assert.equal(humanBytes(1536), "1.5 KiB");
  assert.equal(parseHumanBytes("1.2G"), Math.round(1.2 * 1024 ** 3));
  assert.equal(parseHumanBytes("500M"), 500 * 1024 ** 2);
});

test("registry 聚合模块的路由、概览与动作（概览能拿到 db）", async () => {
  const db = openDatabase(":memory:");
  const fake: Module = {
    id: "demo",
    title: "示例",
    routes: [{ method: "GET", path: "/api/demo/ping", handler: () => ({ body: { pong: true } }) }],
    // 概览要能读到库里的用户知识，否则"待确认"这类数字会跟模块页对不上
    summary: async (summaryDb) => [
      { label: "计数", value: summaryDb === db ? 42 : -1 },
    ],
    actions: [{ id: "demo.do", requiresRoot: false, description: "示例动作" }],
  };
  const registry = createRegistry([fake]);
  assert.equal(registry.list()[0]?.id, "demo");
  assert.equal(registry.routes.length, 1);
  assert.deepEqual(await registry.overview(db), [{ label: "计数", value: 42 }]);
  assert.deepEqual(registry.actions(), [
    { module: "demo", id: "demo.do", requiresRoot: false, description: "示例动作" },
  ]);
});

test("registry 在单个模块概览抛错时不影响整体", async () => {
  const db = openDatabase(":memory:");
  const bad: Module = {
    id: "bad",
    title: "坏模块",
    routes: [],
    summary: async () => {
      throw new Error("boom");
    },
  };
  const good: Module = {
    id: "good",
    title: "好模块",
    routes: [],
    summary: async () => [{ label: "ok", value: 1 }],
  };
  const registry = createRegistry([bad, good]);
  assert.deepEqual(await registry.overview(db), [{ label: "ok", value: 1 }]);
});
