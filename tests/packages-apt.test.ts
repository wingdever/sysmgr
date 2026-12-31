import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAptIndex,
  parseAptList,
  parseAptSearch,
  parseAptUpgradable,
  parseAutoremove,
  parseDebianStanza,
  parseDpkgQuery,
} from "../src/modules/packages/apt.ts";

test("parseDpkgQuery 解析 dpkg-query 输出", () => {
  const out = parseDpkgQuery("bash\t5.2.21-2ubuntu4\nzsh\t5.9-6ubuntu2\n\n");
  assert.deepEqual(out, [
    { name: "bash", version: "5.2.21-2ubuntu4" },
    { name: "zsh", version: "5.9-6ubuntu2" },
  ]);
});

test("parseAptSearch 解析名字与描述，跳过警告行", () => {
  const out = parseAptSearch(
    "WARNING: apt does not have a stable CLI interface.\n" +
      "bash - GNU Bourne Again SHell\n" +
      "bash-completion - programmable completion for the bash shell\n",
  );
  assert.deepEqual(out, [
    { name: "bash", description: "GNU Bourne Again SHell" },
    { name: "bash-completion", description: "programmable completion for the bash shell" },
  ]);
});

test("parseAptList 解析已安装 / 可升级 / 本地安装标记", () => {
  const stdout = [
    "Listing...",
    "bash/noble,noble,now 5.2.21-2ubuntu4 amd64 [installed]",
    "curl/noble-updates,noble-security 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]",
    "avalokita/now 1.0.1.2-1 amd64 [installed,local]",
    "zsh/noble,noble 5.9-6ubuntu2 amd64",
  ].join("\n");
  const entries = parseAptList(stdout);
  assert.equal(entries.length, 4);

  assert.equal(entries[0]?.name, "bash");
  assert.equal(entries[0]?.repo, "noble");
  assert.equal(entries[0]?.installed, "5.2.21-2ubuntu4");
  assert.equal(entries[0]?.upgradableFrom, null);

  assert.equal(entries[1]?.name, "curl");
  assert.deepEqual(entries[1]?.suites, ["noble-updates", "noble-security"]);
  assert.equal(entries[1]?.upgradableFrom, "8.5.0-2ubuntu10.5");
  assert.equal(entries[1]?.installed, null);

  assert.equal(entries[2]?.local, true);
  assert.equal(entries[2]?.installed, "1.0.1.2-1");

  assert.equal(entries[3]?.name, "zsh");
  assert.equal(entries[3]?.version, "5.9-6ubuntu2");
  assert.equal(entries[3]?.installed, null);
});

test("parseAptUpgradable 带安全更新标记并去重", () => {
  const stdout = [
    "Listing...",
    "curl/noble-updates,noble-security 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]",
    "nano/noble-updates 7.2-2ubuntu0.1 amd64 [upgradable from: 7.2-2]",
    "curl/noble-security 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]",
  ].join("\n");
  const updates = parseAptUpgradable(stdout);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0], {
    name: "curl",
    current: "8.5.0-2ubuntu10.5",
    next: "8.5.0-2ubuntu10.6",
    security: true,
  });
  assert.equal(updates[1]?.security, false);
});

test("parseDebianStanza 取第一段并拼接续行", () => {
  const kv = parseDebianStanza(
    [
      "Package: bash",
      "Version: 5.2",
      "Description: GNU shell",
      " and more text",
      "",
      "Package: other",
    ].join("\n"),
  );
  assert.equal(kv["Package"], "bash");
  assert.equal(kv["Description"], "GNU shell and more text");
  assert.equal(kv["Version"], "5.2");
});

test("parseAutoremove 只取 Remv/Purg 的包名", () => {
  const out = parseAutoremove(
    [
      "Reading package lists...",
      "Remv libfoo1 [1.0-1]",
      "Remv libbar2:amd64 [2.0-1]",
      "Purg libbaz3 [3.0-1]",
      "0 upgraded, 0 newly installed, 3 to remove.",
    ].join("\n"),
  );
  assert.deepEqual(out, ["libfoo1", "libbar2", "libbaz3"]);
});

test("buildAptIndex：可选依赖选已安装者、虚拟包归位、版本约束剥离", () => {
  const stdout = [
    // name \t version \t depends \t provides
    "a\t1.0\tb (>= 1.0), c | d, ghostlib\t",
    "b\t2.0\tc\tvirt-sonic",
    "c\t3.0\t\t",
    "d\t4.0\tvirt-sonic, a:any\t",
  ].join("\n");
  const idx = buildAptIndex(stdout);
  assert.deepEqual([...idx.version.keys()], ["a", "b", "c", "d"]);
  // a: b 与 c（c 已安装，优先于 d）；ghostlib 无法归位
  assert.deepEqual(idx.deps.get("a"), ["b", "c"]);
  assert.deepEqual(idx.deps.get("b"), ["c"]);
  // d: 虚拟包 virt-sonic → b；a:any → a
  assert.deepEqual(idx.deps.get("d"), ["a", "b"]);
  assert.deepEqual(idx.rdeps.get("c"), ["a", "b"]);
  assert.equal(idx.unresolved, 1);
});
