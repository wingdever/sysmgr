import assert from "node:assert/strict";
import { test } from "node:test";
import { registry } from "../src/app.ts";
import { isValidUnitName } from "../src/core/exec.ts";
import { buildUnitCommand, JOB_VERBS, SERVICE_VERBS } from "../src/modules/services/control.ts";
import {
  classifyUnit,
  countUnits,
  parseAnalyze,
  parseBlame,
  parseShow,
  pickKeyProps,
  sortUnits,
  toMilliseconds,
  unitType,
} from "../src/modules/services/model.ts";
import { actionIds, parseAgentRequest, prepare } from "../src/helper/actions.ts";
import type { ServiceUnit, UnitRow } from "../src/modules/services/types.ts";

// ---------------------------------------------------------------------------
// 单元名校验（写操作的信任边界，core 级、模块与助手共用）
// ---------------------------------------------------------------------------

test("isValidUnitName：合法单元名", () => {
  for (const name of [
    "sshd.service",
    "getty@tty1.service",
    "systemd-fsck@dev-disk.service",
    "app-ghostty-surface.scope",
    "shadow.timer",
    "dev-tpm0.device",
    "my_unit+1.socket",
  ]) {
    assert.equal(isValidUnitName(name), true, name);
  }
});

test("isValidUnitName：拒绝路径穿越、选项注入、空与无后缀", () => {
  for (const name of [
    "",
    "../../etc/passwd",
    "foo/bar.service",
    "-rf.service",
    "--now.service",
    "foo",
    "foo.",
    ".service",
    "foo.service; rm -rf /",
    "foo service.service",
    "foo.service\nbar",
    "$(id).service",
    "foo.exe",
    `a${"b".repeat(300)}.service`,
  ]) {
    assert.equal(isValidUnitName(name), false, JSON.stringify(name));
  }
});

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

test("parseShow：Key=Value，同名多值保留为数组", () => {
  const props = parseShow(
    ["Id=foo.service", "ExecStart=/bin/a --x", "ExecStart=/bin/b", "Empty=", "", "NoEquals"].join("\n"),
  );
  assert.deepEqual(props.ExecStart, ["/bin/a --x", "/bin/b"]);
  assert.deepEqual(props.Id, ["foo.service"]);
  assert.deepEqual(props.Empty, [""]);
  assert.equal("NoEquals" in props, false);
});

test("pickKeyProps：只挑关键属性，缺项不出现", () => {
  const key = pickKeyProps({ Description: ["你好"], MainPID: ["123"], Unrelated: ["x"] });
  assert.equal(key.Description, "你好");
  assert.equal(key.MainPID, "123");
  assert.equal("Unrelated" in key, false);
  assert.equal("NRestarts" in key, false);
});

test("unitType：取最后一段后缀", () => {
  assert.equal(unitType("a.b.service"), "service");
  assert.equal(unitType("getty@tty1.service"), "service");
  assert.equal(unitType("noversion"), "");
});

test("classifyUnit / countUnits / sortUnits：失败置顶、瞬态识别", () => {
  const rows: UnitRow[] = [
    { unit: "ok.service", load: "loaded", active: "active", sub: "running", description: "ok" },
    { unit: "bad.service", load: "loaded", active: "failed", sub: "failed", description: "bad" },
    { unit: "off.timer", load: "loaded", active: "inactive", sub: "dead", description: "timer" },
    { unit: "run-x.scope", load: "loaded", active: "active", sub: "running", description: "temp" },
  ];
  const units = [
    classifyUnit(rows[0] as UnitRow, "enabled", "system"),
    classifyUnit(rows[1] as UnitRow, "disabled", "system"),
    classifyUnit(rows[2] as UnitRow, "enabled", "system"),
    classifyUnit(rows[3] as UnitRow, null, "user"), // 无单元文件
  ];

  assert.deepEqual(
    units.map((u) => [u.unit, u.failed, u.on, u.transient]),
    [
      ["ok.service", false, true, false],
      ["bad.service", true, false, false],
      ["off.timer", false, false, false],
      ["run-x.scope", false, true, true],
    ],
  );

  const counts = countUnits(units);
  assert.equal(counts.total, 4);
  assert.equal(counts.failed, 1);
  assert.equal(counts.on, 2);
  assert.equal(counts.inactive, 1);
  assert.equal(counts.enabled, 2);
  assert.equal(counts.transient, 1);
  assert.equal(counts.services, 2);
  assert.equal(counts.timers, 1);

  assert.deepEqual(sortUnits(units).map((u) => u.unit), [
    "bad.service",
    "ok.service",
    "run-x.scope",
    "off.timer",
  ]);
});

test("classifyUnit：fileState=transient 也算瞬态", () => {
  const row: UnitRow = { unit: "x.scope", load: "loaded", active: "active", sub: "running", description: "" };
  assert.equal(classifyUnit(row, "transient", "user").transient, true);
});

test("toMilliseconds：微秒→毫秒，0/负数/非数 → null", () => {
  assert.equal(toMilliseconds(1792166400000000), 1792166400000);
  assert.equal(toMilliseconds(0), null);
  assert.equal(toMilliseconds(-5), null);
  assert.equal(toMilliseconds(undefined), null);
  assert.equal(toMilliseconds("1500"), 2); // 字符串也接受，四舍五入
});

test("parseAnalyze：分阶段、总计、抵达目标", () => {
  const text =
    "Startup finished in 19.944s (firmware) + 8.217s (loader) + 474ms (kernel) + 2.577s (initrd) + 10.146s (userspace) = 41.361s \n" +
    "graphical.target reached after 10.145s in userspace.\n";
  const parsed = parseAnalyze(text);
  assert.deepEqual(parsed.phases, [
    { name: "firmware", ms: 19944 },
    { name: "loader", ms: 8217 },
    { name: "kernel", ms: 474 },
    { name: "initrd", ms: 2577 },
    { name: "userspace", ms: 10146 },
  ]);
  assert.equal(parsed.totalMs, 41361);
  assert.equal(parsed.targetMs, 10145);
  assert.ok(parsed.summary.startsWith("Startup finished in 19.944s"));
});

test("parseAnalyze：无输出时各字段为空/空数组", () => {
  const parsed = parseAnalyze("");
  assert.deepEqual(parsed.phases, []);
  assert.equal(parsed.totalMs, null);
  assert.equal(parsed.targetMs, null);
  assert.equal(parsed.summary, "");
});

test("parseBlame：按耗时降序，支持 ms/s/min/us", () => {
  const text = ["  1.234s foo.service", "  50ms bar.service", "1min 30s baz.service", "  300us qux.service"].join("\n");
  const entries = parseBlame(text);
  assert.deepEqual(entries, [
    { unit: "foo.service", ms: 1234 },
    { unit: "bar.service", ms: 50 },
    { unit: "qux.service", ms: 0 },
  ]);
  // "1min 30s" 不匹配单行格式 → 被忽略（blame 实际不会这样输出）
  assert.equal(entries.length, 3);
});

// ---------------------------------------------------------------------------
// 命令构造：user 与 system 两条路径共用同一来源
// ---------------------------------------------------------------------------

test("buildUnitCommand：作业类动词加 --no-block；enable/disable/reset-failed 不加", () => {
  assert.deepEqual(JOB_VERBS, ["start", "stop", "restart", "reload"]);

  const restart = buildUnitCommand("system", "restart", "foo.service");
  assert.equal(typeof restart, "object");
  assert.deepEqual((restart as { argv: string[] }).argv, [
    "restart",
    "--no-block",
    "--no-pager",
    "--no-ask-password",
    "foo.service",
  ]);

  const enable = buildUnitCommand("system", "enable", "foo.service");
  assert.deepEqual((enable as { argv: string[] }).argv, [
    "enable",
    "--no-pager",
    "--no-ask-password",
    "foo.service",
  ]);

  // user 范围只在最前面多一个 --user，其余完全一致
  const userStop = buildUnitCommand("user", "stop", "bar.service");
  assert.deepEqual((userStop as { argv: string[] }).argv, [
    "--user",
    "stop",
    "--no-block",
    "--no-pager",
    "--no-ask-password",
    "bar.service",
  ]);
});

test("buildUnitCommand：非法动词与非法单元名都返回错误字符串（不返回命令）", () => {
  assert.equal(typeof buildUnitCommand("system", "rm", "foo.service"), "string");
  assert.match(buildUnitCommand("system", "rm", "foo.service") as string, /不支持的动词/);
  assert.equal(typeof buildUnitCommand("system", "restart", "../../x"), "string");
  assert.match(buildUnitCommand("system", "restart", "../../x") as string, /非法单元名/);
  // 所有合法动词都能构造出以该动词开头的命令
  for (const verb of SERVICE_VERBS) {
    const command = buildUnitCommand("system", verb, "foo.service");
    assert.equal(typeof command, "object", verb);
    assert.equal((command as { argv: string[] }).argv[0], verb);
  }
});

// ---------------------------------------------------------------------------
// 特权助手的信任边界
// ---------------------------------------------------------------------------

test("parseAgentRequest：拒绝非 JSON / 非对象 / 缺 action / args 类型不对", () => {
  assert.equal(typeof parseAgentRequest("not json"), "string");
  assert.equal(typeof parseAgentRequest("[1,2]"), "string");
  assert.equal(typeof parseAgentRequest('{"args":{}}'), "string");
  assert.equal(typeof parseAgentRequest('{"action":"a","args":[1]}'), "string");
  assert.equal(typeof parseAgentRequest(""), "string");

  assert.deepEqual(parseAgentRequest('{"action":"services.start","args":{"unit":"a.service"}}'), {
    action: "services.start",
    args: { unit: "a.service" },
  });
  // 省略 args → 空对象
  assert.deepEqual(parseAgentRequest('{"action":"services.start"}'), {
    action: "services.start",
    args: {},
  });
});

test("prepare：只接受白名单动作，且参数再校验一次", () => {
  // 未登记的动作一律拒绝（这是助手唯一的入口）
  for (const action of ["exec", "shell", "services.rm", "packages.install", ""]) {
    const result = prepare({ action, args: { unit: "a.service" } });
    assert.equal(typeof result, "string", action);
  }

  // 白名单动作 + 合法单元 → 真正的 argv
  const prepared = prepare({ action: "services.restart", args: { unit: "a.service" } });
  assert.deepEqual((prepared as { argv: string[] }).argv, [
    "restart",
    "--no-block",
    "--no-pager",
    "--no-ask-password",
    "a.service",
  ]);

  // 白名单动作 + 非法单元 → 拒绝（调用方不可信）
  assert.equal(typeof prepare({ action: "services.restart", args: {} }), "string");
  assert.equal(typeof prepare({ action: "services.restart", args: { unit: "-rf.service" } }), "string");
  assert.equal(
    typeof prepare({ action: "services.restart", args: { unit: "a.service; rm -rf /" } }),
    "string",
  );
});

test("助手实现与模块声明一致（防止两边漂移）", () => {
  const declared = registry.actions().map((action) => `${action.id}`).sort();
  const implemented = actionIds();

  // 1) 助手绝不实现"未声明"的动作
  for (const id of implemented) {
    assert.ok(declared.includes(id), `助手实现了未声明的动作：${id}`);
  }

  // 2) services 模块声明的动作必须**全部**有实现（它是助手当前完整支持的那个模块）
  const servicesDeclared = registry
    .actions()
    .filter((action) => action.module === "services")
    .map((action) => action.id)
    .sort();
  assert.deepEqual(implemented, servicesDeclared);

  // 3) 已声明但助手尚未实现的动作：只允许是下面这份已知待办（棘轮）。
  //    新增一个"声明了却没实现"的动作时本测试会失败——要么补实现，要么显式加进这里。
  const knownPending = [
    "packages.clean-cache",
    "packages.install",
    "packages.remove",
    "packages.upgrade",
    "ports.kill",
  ];
  const pending = registry
    .actions()
    .map((action) => action.id)
    .filter((id) => !implemented.includes(id))
    .sort();
  for (const id of pending) {
    assert.ok(knownPending.includes(id), `出现了未实现的特权动作，请补实现或更新本测试：${id}`);
  }
});

// ---------------------------------------------------------------------------
// 路由装配：路径不互相遮蔽
// ---------------------------------------------------------------------------

test("services 路由：/units 与 /unit/:unit 段数不同，不会互相遮蔽", async () => {
  const { matchPath } = await import("../src/core/router.ts");
  assert.deepEqual(matchPath("/api/services/units", "/api/services/units"), {});
  assert.equal(matchPath("/api/services/unit/:unit", "/api/services/units"), null);
  assert.deepEqual(matchPath("/api/services/unit/:unit", "/api/services/unit/sshd.service"), {
    unit: "sshd.service",
  });
  // 带 @ 与百分号编码的名字
  assert.deepEqual(
    matchPath("/api/services/unit/:unit", "/api/services/unit/getty%40tty1.service"),
    { unit: "getty@tty1.service" },
  );
});

test("sortUnits 不修改入参", () => {
  const units: ServiceUnit[] = [
    classifyUnit(
      { unit: "b.service", load: "loaded", active: "failed", sub: "failed", description: "" },
      "disabled",
      "system",
    ),
    classifyUnit(
      { unit: "a.service", load: "loaded", active: "active", sub: "running", description: "" },
      "enabled",
      "system",
    ),
  ];
  const before = units.map((u) => u.unit);
  sortUnits(units);
  assert.deepEqual(units.map((u) => u.unit), before);
});
