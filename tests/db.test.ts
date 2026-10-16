import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { listTables, migrate, openDatabase, userVersion } from "../src/core/db.ts";

function tempMigrations(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "sysmgr-mig-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

test("migrate 按序应用并记录 user_version，重复执行幂等", () => {
  const dir = tempMigrations({
    "001_init.sql": "CREATE TABLE a(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT;",
    "002_more.sql": "CREATE TABLE b(id INTEGER PRIMARY KEY);",
  });
  const db = openDatabase(":memory:");

  const first = migrate(db, dir);
  assert.equal(first.from, 0);
  assert.equal(first.to, 2);
  assert.deepEqual(first.applied, ["001_init.sql", "002_more.sql"]);
  assert.equal(userVersion(db), 2);
  assert.deepEqual(listTables(db).sort(), ["a", "b"]);

  const second = migrate(db, dir);
  assert.deepEqual(second.applied, []);
  assert.equal(second.from, 2);
  assert.equal(second.to, 2);
});

test("migrate 失败时整体回滚且不推进版本", () => {
  const dir = tempMigrations({
    "001_bad.sql": "CREATE TABLE ok(id INTEGER PRIMARY KEY); CREATE TABLE bad(;",
  });
  const db = openDatabase(":memory:");
  assert.throws(() => migrate(db, dir), /迁移 001_bad\.sql 失败/);
  assert.equal(userVersion(db), 0);
  assert.deepEqual(listTables(db), []); // DDL 已随事务回滚
});

test("openDatabase 启用外键约束", () => {
  const db = openDatabase(":memory:");
  const row = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
  assert.equal(row.foreign_keys, 1);
});

test("外键 ON DELETE 生效：删除标签级联清除关联", () => {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  db.exec("INSERT INTO tag(id,name,created_at) VALUES(1,'t',0)");
  db.exec("INSERT INTO project(id,name,created_at,updated_at) VALUES(1,'p',0,0)");
  db.exec("INSERT INTO project_tag(project_id,tag_id) VALUES(1,1)");
  db.exec("DELETE FROM tag WHERE id=1");
  const count = db.prepare("SELECT count(*) AS c FROM project_tag").get() as { c: number };
  assert.equal(count.c, 0);
});

test("内置迁移可成功应用且包含领域最小集各表", () => {
  const db = openDatabase(":memory:");
  const result = migrate(db, config.migrationsDir);
  assert.ok(result.to >= 4, "应至少应用 004_unmanaged");
  const tables = listTables(db);
  for (const expected of ["setting", "tag", "project", "port_claim", "project_tag", "unmanaged"]) {
    assert.ok(tables.includes(expected), `缺表: ${expected}`);
  }
});
