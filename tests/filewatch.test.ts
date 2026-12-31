import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import * as model from "../src/modules/filewatch/model.ts";
import type { FsEntry } from "../src/modules/filewatch/types.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

function entry(over: Partial<FsEntry> & { path: string }): FsEntry {
  return {
    kind: "file",
    size: 10,
    mtime: 1000,
    mode: 0o644,
    uid: 1000,
    gid: 1000,
    hash: "h1",
    ...over,
  };
}

test("diffSnapshots：added / removed / modified 及变更字段", () => {
  const prev = [
    entry({ path: "/a" }),
    entry({ path: "/b" }),
    entry({ path: "/c", mode: 0o600 }),
  ];
  const curr = [
    entry({ path: "/a" }), // 未变
    entry({ path: "/b", size: 20, mtime: 2000, hash: "h2" }), // 内容变
    entry({ path: "/c", mode: 0o644 }), // 权限变
    entry({ path: "/d" }), // 新增
  ];
  const changes = model.diffSnapshots(prev, curr);
  const byPath = new Map(changes.map((c) => [c.path, c]));
  assert.equal(byPath.has("/a"), false);
  assert.equal(byPath.get("/b")?.change, "modified");
  assert.deepEqual(byPath.get("/b")?.detail.fields, ["size", "mtime", "hash"]);
  assert.equal(byPath.get("/c")?.change, "modified");
  assert.deepEqual(byPath.get("/c")?.detail.fields, ["mode"]);
  assert.equal(byPath.get("/d")?.change, "added");
  // prev 没有 /b 的删除场景
  const removed = model.diffSnapshots([entry({ path: "/x" })], []);
  assert.equal(removed[0]?.change, "removed");
  assert.equal(removed[0]?.path, "/x");
});

test("filewatch：首次扫描为基线，之后扫描差分出增删改", () => {
  const dir = mkdtempSync(join(tmpdir(), "sysmgr-fw-"));
  try {
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "a.conf"), "one\n");
    writeFileSync(join(dir, "sub", "b.conf"), "two\n");
    const db = freshDb();
    const added = model.addRoot(db, dir, "test");
    assert.equal(typeof added, "object");

    const first = model.scanAll(db, { now: 1_700_000_000_000 });
    assert.equal(first.length, 1);
    assert.equal(first[0]?.baseline, true);
    assert.equal(first[0]?.changes, 0);
    assert.equal(model.listChanges(db, { hours: 24 }, 1_700_000_000_000).length, 0);

    // 改内容、加文件、删文件
    writeFileSync(join(dir, "a.conf"), "one changed\n");
    writeFileSync(join(dir, "new.conf"), "new\n");
    rmSync(join(dir, "sub", "b.conf"));
    const second = model.scanAll(db, { now: 1_700_000_060_000 });
    assert.equal(second[0]?.baseline, false);
    assert.equal(second[0]?.changes, 3);
    const changes = model.listChanges(db, { hours: 24 }, 1_700_000_060_000);
    const byPath = new Map(changes.map((c) => [c.path, c]));
    assert.equal(byPath.get(join(dir, "a.conf"))?.change, "modified");
    assert.equal(byPath.get(join(dir, "new.conf"))?.change, "added");
    assert.equal(byPath.get(join(dir, "sub", "b.conf"))?.change, "removed");

    // 状态里每个根有一条最近扫描
    const status = model.scanStatus(db);
    assert.equal(status.length, 1);
    assert.equal(status[0]?.lastScan?.changes, 3);

    // 删除根目录会级联清理快照
    const rootId = (added as { id: number }).id;
    assert.equal(model.deleteRoot(db, rootId), true);
    assert.equal(model.listRoots(db).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("filewatch：根目录存在性/路径校验与默认预设", () => {
  const db = freshDb();
  model.ensureRoots(db, "/home/tester");
  const roots = model.listRoots(db);
  assert.ok(roots.some((r) => r.path === "/home/tester/.ssh"));
  assert.ok(roots.some((r) => r.path === "/etc/ssh"));
  // 重复添加已存在路径被拒
  assert.equal(typeof model.addRoot(db, "/home/tester/.ssh"), "string");
  // 非绝对路径被拒
  assert.equal(typeof model.addRoot(db, "relative/path"), "string");
});
