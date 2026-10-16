import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { FsError, listDirectories } from "../src/core/fs.ts";

const root = mkdtempSync(join(tmpdir(), "sysmgr-fs-"));
mkdirSync(join(root, "alpha"));
mkdirSync(join(root, "beta"));
mkdirSync(join(root, ".hidden"));
writeFileSync(join(root, "note.txt"), "x");

after(() => rmSync(root, { recursive: true, force: true }));

test("listDirectories 只列目录，默认隐藏 dot 目录", async () => {
  const listing = await listDirectories(root);
  assert.deepEqual(
    listing.entries.map((e) => e.name),
    ["alpha", "beta"], // note.txt 被排除，.hidden 默认隐藏
  );
  assert.equal(listing.path, root);
  assert.equal(listing.name, root.split("/").pop());
  assert.equal(listing.parent, root.split("/").slice(0, -1).join("/"));
});

test("listDirectories showHidden 时包含隐藏目录", async () => {
  const listing = await listDirectories(root, { showHidden: true });
  const names = listing.entries.map((e) => e.name);
  assert.equal(names.length, 3);
  assert.ok(names.includes(".hidden"));
  assert.ok(listing.entries.find((e) => e.name === ".hidden")?.hidden);
});

test("listDirectories 根目录无 parent，且给出常用快捷入口", async () => {
  const listing = await listDirectories("/");
  assert.equal(listing.parent, null);
  assert.equal(listing.name, "/");
  assert.ok(listing.shortcuts.some((s) => s.label === "主目录"));
});

test("listDirectories 不存在的目录抛 FsError(ENOENT)", async () => {
  await assert.rejects(
    () => listDirectories(join(root, "does-not-exist")),
    (error: unknown) => error instanceof FsError && (error as FsError).code === "ENOENT",
  );
});
