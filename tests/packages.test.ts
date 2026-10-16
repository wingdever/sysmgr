import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseKeyValues,
  parseQOutput,
  parseSearchOutput,
  parseUpdateLines,
} from "../src/modules/packages/model.ts";

test("parseQOutput 解析 pacman -Q 输出", () => {
  const out = parseQOutput("bash 5.2.037-1\nzsh 5.9-4\n\n");
  assert.deepEqual(out, [
    { name: "bash", version: "5.2.037-1" },
    { name: "zsh", version: "5.9-4" },
  ]);
});

test("parseSearchOutput 解析标题行 + 描述行", () => {
  const stdout = [
    "extra/zsh 5.9-4 [installed]",
    "    A very advanced and programmable command interpreter",
    "core/less 668-1",
    "    A terminal based program for viewing text files",
  ].join("\n");
  const out = parseSearchOutput(stdout);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    repo: "extra",
    name: "zsh",
    version: "5.9-4",
    installed: null,
    description: "A very advanced and programmable command interpreter",
  });
  assert.equal(out[1]?.name, "less");
});

test("parseSearchOutput 处理已安装且带旧版本号", () => {
  const out = parseSearchOutput("extra/zsh 5.9-4 [installed: 5.9-3]\n    desc");
  assert.equal(out[0]?.installed, "5.9-3");
});

test("parseUpdateLines 解析 name old -> new", () => {
  const out = parseUpdateLines("linux 6.10.1-1 -> 6.10.2-1\nfoo 1.0-1 -> 1.1-1\n");
  assert.deepEqual(out, [
    { name: "linux", current: "6.10.1-1", next: "6.10.2-1" },
    { name: "foo", current: "1.0-1", next: "1.1-1" },
  ]);
});

test("parseKeyValues 解析键值块并拼接续行", () => {
  const stdout = [
    "Name            : zsh",
    "Version         : 5.9-4",
    "Optional Deps   : pcre2: for regex",
    "                  gdbm: for db",
    "",
  ].join("\n");
  const kv = parseKeyValues(stdout);
  assert.equal(kv["Name"], "zsh");
  assert.equal(kv["Version"], "5.9-4");
  assert.equal(kv["Optional Deps"], "pcre2: for regex gdbm: for db");
});
