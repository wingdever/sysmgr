import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matchPath } from "../src/core/router.ts";
import { inspectDesktopEntry } from "../src/modules/apps/desktop.ts";
import { desktopRoutes } from "../src/modules/desktops/routes.ts";
import { buildDesktops, desktopStats, statusOf } from "../src/modules/desktops/model.ts";
import type { DesktopInspection, InspectedDesktop } from "../src/modules/apps/desktop.ts";
import type { AppLauncher } from "../src/modules/apps/types.ts";
import type { DesktopFile } from "../src/modules/desktops/types.ts";

// ---------------------------------------------------------------------------
// inspectDesktopEntry：完整解析 + 不可用的原因代码
// ---------------------------------------------------------------------------

test("inspectDesktopEntry：合法 Application 可用，字段齐全", () => {
  const info = inspectDesktopEntry(
    "[Desktop Entry]\nType=Application\nName=Foo\nName[zh_CN]=福\nIcon=foo\nExec=foo %U\nTerminal=true\nNoDisplay=true\nCategories=Utility;Game;\n",
    "zh_CN.UTF-8",
  );
  assert.equal(info.usable, true);
  assert.equal(info.reasonCode, null);
  assert.equal(info.reason, null);
  assert.equal(info.name, "福"); // 本地化优先
  assert.equal(info.icon, "foo");
  assert.equal(info.type, "Application");
  assert.equal(info.exec, "foo %U");
  assert.equal(info.terminal, true);
  assert.equal(info.noDisplay, true);
  assert.deepEqual(info.categories, ["Utility", "Game"]);
});

test("inspectDesktopEntry：逐个给出不可用的原因代码", () => {
  const cases: Array<[string, string, string]> = [
    ["plain text, no group", "no-group", "[Desktop Entry]"],
    ["[Desktop Entry]\nType=Link\nName=X\n", "not-application", "Application"],
    ["[Desktop Entry]\nType=Application\nName=X\nHidden=true\nExec=x\n", "hidden", "已删除"],
    ["[Desktop Entry]\nType=Application\nName=X\n", "no-exec", "Exec="],
    ["[Desktop Entry]\nType=Application\nExec=x\n", "no-name", "Name="],
  ];
  for (const [text, code, needle] of cases) {
    const info = inspectDesktopEntry(text);
    assert.equal(info.usable, false, text);
    assert.equal(info.reasonCode, code, text);
    assert.ok(info.reason?.includes(needle), `${code}: ${info.reason}`);
  }
});

test("statusOf：usable / hidden / not-application / invalid 归类", () => {
  const info = (over: Partial<DesktopInspection>): DesktopInspection => ({
    usable: true,
    reasonCode: null,
    reason: null,
    type: "Application",
    name: "X",
    icon: null,
    exec: "x",
    terminal: false,
    noDisplay: false,
    hidden: false,
    categories: [],
    ...over,
  });
  assert.equal(statusOf(info({})), "app");
  assert.equal(statusOf(info({ noDisplay: true })), "no-display");
  assert.equal(statusOf(info({ usable: false, reasonCode: "hidden" })), "hidden");
  assert.equal(statusOf(info({ usable: false, reasonCode: "not-application" })), "not-application");
  assert.equal(statusOf(info({ usable: false, reasonCode: "no-exec" })), "invalid");
  assert.equal(statusOf(info({ usable: false, reasonCode: "no-group" })), "invalid");
});

// ---------------------------------------------------------------------------
// buildDesktops：纯函数组装（状态 + 包归属 + 归属应用）
// ---------------------------------------------------------------------------

function inspection(path: string, text: string): InspectedDesktop {
  return { path, info: inspectDesktopEntry(text) };
}

function launcherOf(path: string, execRaw: string): AppLauncher {
  return {
    path,
    name: "X",
    icon: null,
    categories: [],
    terminal: false,
    noDisplay: false,
    execRaw,
    exec: execRaw,
    args: [],
    package: null,
  };
}

test("buildDesktops：状态、包归属、归属应用三件事都正确", () => {
  const foo = "/usr/share/applications/foo.desktop";
  const bar = "/usr/share/applications/bar.desktop";
  const hidden = "/usr/share/applications/hidden.desktop";
  const link = "/usr/share/applications/link.desktop";

  const inspections: InspectedDesktop[] = [
    inspection(foo, "[Desktop Entry]\nType=Application\nName=Foo\nExec=/bin/true\n"),
    inspection(bar, "[Desktop Entry]\nType=Application\nName=Bar\nExec=/bin/true\n"),
    inspection(hidden, "[Desktop Entry]\nType=Application\nName=H\nExec=/bin/true\nNoDisplay=true\n"),
    inspection(link, "[Desktop Entry]\nType=Link\nName=L\nExec=x\n"),
  ];
  const launchers: AppLauncher[] = [
    launcherOf(foo, "/bin/true"),
    launcherOf(bar, "/bin/true"),
    { ...launcherOf(hidden, "/bin/true"), noDisplay: true },
  ];
  // Foo/Bar 同命令 → 归入同一个应用（键是 commandKey，值才是应用 id）
  const appByKey = new Map([["/bin/true", { id: "exec:/bin/true", name: "Foo" }]]);
  const owners = new Map([[foo, "foopkg"]]);

  const items = buildDesktops({ inspections, launchers, owners, appByKey });
  const byPath = new Map(items.map((d) => [d.path, d]));

  assert.equal(items.length, 4);
  assert.equal(byPath.get(foo)?.status, "app");
  assert.equal(byPath.get(foo)?.package, "foopkg");
  assert.equal(byPath.get(foo)?.appName, "Foo");
  assert.equal(byPath.get(bar)?.status, "app");
  assert.equal(byPath.get(bar)?.package, null); // 无主
  assert.equal(byPath.get(bar)?.appName, "Foo"); // 同命令 → 同应用
  assert.equal(byPath.get(hidden)?.status, "no-display");
  assert.equal(byPath.get(hidden)?.appName, "Foo"); // 无菜单项但仍归入同一应用
  assert.equal(byPath.get(link)?.status, "not-application");
  assert.equal(byPath.get(link)?.appId, null); // 非 Application 不归入应用
  assert.equal(byPath.get(link)?.type, "Link");

  const stats = desktopStats(items);
  assert.deepEqual(stats, {
    total: 4,
    apps: 2,
    noDisplay: 1,
    hidden: 0,
    notApplication: 1,
    invalid: 0,
    unmanaged: 3,
    orphan: 1,
  });
});

// ---------------------------------------------------------------------------
// 路由：GET /api/desktops/content 的校验（用临时 XDG 目录，避免碰真实系统）
// ---------------------------------------------------------------------------

async function call(method: string, fullPath: string) {
  const url = new URL(`http://localhost${fullPath}`);
  for (const route of desktopRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, url.pathname);
    if (params) return await route.handler({ url, params } as never);
  }
  throw new Error(`无匹配路由：${method} ${fullPath}`);
}

test("GET /api/desktops/content：只允许已枚举的 .desktop，并返回原始内容", async () => {
  const root = mkdtempSync(join(tmpdir(), "sysmgr-desktops-"));
  const appsDir = join(root, "applications");
  mkdirSync(appsDir);
  const file = join(appsDir, "foo.desktop");
  writeFileSync(file, "[Desktop Entry]\nType=Application\nName=Foo\nExec=/bin/true\n");

  const prevHome = process.env.XDG_DATA_HOME;
  const prevDirs = process.env.XDG_DATA_DIRS;
  process.env.XDG_DATA_HOME = root;
  process.env.XDG_DATA_DIRS = join(root, "nonexistent"); // 不扫真实系统目录
  try {
    const ok = await call("GET", `/api/desktops/content?path=${encodeURIComponent(file)}`);
    assert.equal(ok.status, undefined);
    const body = ok.body as { path: string; content: string };
    assert.equal(body.path, file);
    assert.match(body.content, /Name=Foo/);

    // 缺 path
    assert.equal((await call("GET", "/api/desktops/content")).status, 400);
    // 未枚举的路径（不在 desktop 目录内）
    const outside = await call(
      "GET",
      `/api/desktops/content?path=${encodeURIComponent("/etc/passwd")}`,
    );
    assert.equal(outside.status, 400);

    // 列表也只看得到这个临时文件
    const list = await call("GET", "/api/desktops");
    const items = (list.body as { items: DesktopFile[] }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.path, file);
    assert.equal(items[0]?.status, "app");
  } finally {
    if (prevHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevHome;
    if (prevDirs === undefined) delete process.env.XDG_DATA_DIRS;
    else process.env.XDG_DATA_DIRS = prevDirs;
  }
});
