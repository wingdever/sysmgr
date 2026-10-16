import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import { matchPath } from "../src/core/router.ts";
import {
  parseDesktopEntry,
  parseDesktopEntryGroup,
  parseExec,
  pickLocalized,
  resolveExec,
  tokenizeExec,
} from "../src/modules/apps/desktop.ts";
import {
  appStats,
  buildApps,
  installRoot,
  parsePacmanOwners,
  pickAppName,
} from "../src/modules/apps/model.ts";
import { appRoutes } from "../src/modules/apps/routes.ts";
import * as store from "../src/modules/apps/store.ts";
import { createProject, deleteProject } from "../src/modules/projects/store.ts";
import type { AppLauncher } from "../src/modules/apps/types.ts";
import type { RegistryEntry } from "../src/modules/ports/types.ts";
import type { Project } from "../src/modules/projects/types.ts";

// ---------------------------------------------------------------------------
// desktop 解析
// ---------------------------------------------------------------------------

const SAMPLE = `[Desktop Entry]
Type=Application
Name=QQ
Name[zh_CN]=腾讯QQ
Comment=Chat
Exec=linuxqq %U
Icon=qq
Terminal=false
Categories=Network;InstantMessaging;
NoDisplay=false

[Desktop Action New]
Name=New Window
Exec=linuxqq --new
`;

test("parseDesktopEntry：取 [Desktop Entry] 组，忽略 Action 组", () => {
  const entry = parseDesktopEntry(SAMPLE, "zh_CN");
  assert.ok(entry);
  assert.equal(entry.name, "腾讯QQ"); // 本地化名优先生效
  assert.equal(entry.exec, "linuxqq %U");
  assert.equal(entry.icon, "qq");
  assert.deepEqual(entry.categories, ["Network", "InstantMessaging"]);
  assert.equal(entry.terminal, false);
  assert.equal(entry.noDisplay, false);
});

test("parseDesktopEntry：非 Application / Hidden / 缺 Exec 一律返回 null", () => {
  assert.equal(parseDesktopEntry("[Desktop Entry]\nType=Link\nName=x\nExec=y"), null);
  assert.equal(parseDesktopEntry("[Desktop Entry]\nType=Application\nName=x\nExec=y\nHidden=true"), null);
  assert.equal(parseDesktopEntry("[Desktop Entry]\nType=Application\nName=x"), null);
  assert.equal(parseDesktopEntry("Name=x\nExec=y"), null); // 没有 [Desktop Entry] 组
});

test("parseDesktopEntryGroup 只认 [Desktop Entry] 组", () => {
  const map = parseDesktopEntryGroup(SAMPLE);
  assert.equal(map?.["Name"], "QQ");
  assert.equal(map?.["Name[zh_CN]"], "腾讯QQ");
  assert.equal(map?.["Name"], "QQ"); // Action 组里的 "New Window" 不会覆盖
});

test("pickLocalized：优先 lang_REGION，再 lang，最后退回基础键", () => {
  const map = { Name: "Foo", "Name[zh]": "福", "Name[zh_CN]": "福中" };
  assert.equal(pickLocalized(map, "Name", "zh_CN.UTF-8"), "福中");
  assert.equal(pickLocalized(map, "Name", "zh_TW"), "福");
  assert.equal(pickLocalized(map, "Name", "en_US"), "Foo");
  assert.equal(pickLocalized({}, "Name", "zh"), null);
});

// ---------------------------------------------------------------------------
// Exec 解析
// ---------------------------------------------------------------------------

test("tokenizeExec：引号、字段码与 %% 字面量", () => {
  assert.deepEqual(tokenizeExec("linuxqq %U"), ["linuxqq"]);
  assert.deepEqual(tokenizeExec('env "A=b c" prog %f'), ["env", "A=b c", "prog"]);
  assert.deepEqual(tokenizeExec("prog --flag=%F"), ["prog", "--flag="]);
  assert.deepEqual(tokenizeExec("echo 100%%"), ["echo", "100%"]);
});

test("parseExec：env 前缀、引号赋值、绝对路径", () => {
  assert.deepEqual(parseExec("env FOO=bar /bin/echo %U"), { exec: "/bin/echo", args: [] });
  assert.deepEqual(parseExec('env "QT_QPA_PLATFORM=wayland;xcb" /usr/bin/app %f'), {
    exec: "/usr/bin/app",
    args: [],
  });
  assert.deepEqual(parseExec("env -u FOO -i BAR=1 /bin/x --y"), {
    exec: "/bin/x",
    args: ["--y"],
  });
  assert.deepEqual(parseExec("/opt/QQ/qq %U"), { exec: "/opt/QQ/qq", args: [] });
  // 不同参数需要被保留（用于区分 wine 目标 / Steam 游戏）
  assert.deepEqual(parseExec("steam steam://rungameid/1"), {
    exec: "/usr/bin/steam",
    args: ["steam://rungameid/1"],
  });
});

test("parseExec：解析不出可执行时 exec 为 null", () => {
  assert.deepEqual(parseExec("definitely-not-a-real-binary-xyzzy"), { exec: null, args: [] });
  assert.equal(resolveExec(""), null);
});

test("installRoot：去掉末尾 bin/sbin 段，便于显示安装目录", () => {
  assert.equal(installRoot("/home/wing/Software/VSCode-linux-x64/bin/code"), "/home/wing/Software/VSCode-linux-x64");
  assert.equal(installRoot("/opt/QQ/qq"), "/opt/QQ");
  assert.equal(installRoot("/usr/libexec/foo"), "/usr");
  assert.equal(installRoot(null), null);
});

test("parsePacmanOwners：解析 pacman -Qo 输出", () => {
  const owners = parsePacmanOwners(
    [
      "/usr/share/applications/qq.desktop is owned by linuxqq 5:3.2.34_53644-1",
      "/usr/bin/code is owned by code 1.2.3-1",
      // 目录会带尾斜杠——必须归一化，否则按不带斜杠的路径查不到
      "/opt/google/ is owned by google-chrome 155.0.8059.39-1",
      "error: No package owns /home/wing/x.desktop",
    ].join("\n"),
  );
  assert.equal(owners.get("/usr/share/applications/qq.desktop"), "linuxqq");
  assert.equal(owners.get("/usr/bin/code"), "code");
  assert.equal(owners.get("/opt/google"), "google-chrome");
  assert.equal(owners.size, 3);
});

// ---------------------------------------------------------------------------
// buildApps（纯函数）
// ---------------------------------------------------------------------------

let seq = 0;
function launcher(over: Partial<AppLauncher> = {}): AppLauncher {
  seq += 1;
  return {
    path: `/usr/share/applications/l${seq}.desktop`,
    name: "App",
    icon: null,
    categories: [],
    terminal: false,
    noDisplay: false,
    execRaw: "app",
    exec: "/usr/bin/app",
    args: [],
    package: null,
    ...over,
  };
}

function project(over: Partial<Project> = {}): Project {
  return { id: 1, name: "blog", description: "", path: "/home/wing/Projects/blog", createdAt: 0, updatedAt: 0, ...over };
}

function entry(over: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    protocol: "tcp",
    port: 8080,
    address: "127.0.0.1",
    scope: "loopback",
    state: "LISTEN",
    processes: [],
    claim: null,
    suggestion: null,
    status: "unclaimed",
    ...over,
  };
}

test("pickAppName：优先与 exe 基名一致的启动项", () => {
  const group = [launcher({ name: "New Terminal" }), launcher({ name: "Alacritty" })];
  assert.equal(pickAppName(group, "/usr/bin/alacritty"), "Alacritty");
  assert.equal(pickAppName([launcher({ name: "Only" })], "/usr/bin/whatever"), "Only");
});

test("buildApps：同一命令归并，不同参数分开", () => {
  const apps = buildApps({
    launchers: [
      launcher({ name: "Chrome", exec: "/usr/bin/chrome", path: "/a/chrome.desktop" }),
      launcher({ name: "Chrome", exec: "/usr/bin/chrome", path: "/b/chrome.desktop" }),
      launcher({ name: "Game A", exec: "/usr/bin/steam", args: ["steam://a"] }),
      launcher({ name: "Game B", exec: "/usr/bin/steam", args: ["steam://b"] }),
    ],
    registry: [],
    projects: [],
    owners: new Map(),
    assignments: new Map(),
  });
  // Chrome 的两个 desktop 合成一个；两个 Steam 游戏各自独立
  assert.equal(apps.length, 3);
  const chrome = apps.find((a) => a.name === "Chrome");
  assert.equal(chrome?.launchers.length, 2);
  assert.equal(apps.filter((a) => a.exec === "/usr/bin/steam").length, 2);
});

test("buildApps：项目匹配 + 端口按项目/进程/包三种方式归位", () => {
  const blog = project({ id: 7, name: "blog", path: "/home/wing/Projects/blog" });
  const launchers = [
    // 位于项目目录内的应用（无包）
    launcher({ name: "Blog App", exec: "/home/wing/Projects/blog/build/app", package: null }),
    // 通过进程 exe 归位的应用
    launcher({ name: "Chromium", exec: "/usr/bin/chromium", package: "chromium" }),
    // 通过包归位的应用（exe 与真实进程不同，如 QQ 的包装脚本）
    launcher({ name: "QQ", exec: "/usr/bin/linuxqq", package: "linuxqq" }),
  ];
  const registry: RegistryEntry[] = [
    // ① 项目归属（已登记）
    entry({
      port: 3000,
      status: "matched",
      claim: {
        id: 1, port: 3000, protocol: "tcp", purpose: "blog dev", description: "",
        projectId: 7, unit: null, source: "manual", createdAt: 0, updatedAt: 0,
      },
    }),
    // ② 进程 exe 精确匹配
    entry({ port: 46107, processes: [{ name: "chromium", pid: 2, fd: 3, exe: "/usr/bin/chromium" }] }),
    // ③ 进程所属包匹配
    entry({ port: 4001, processes: [{ name: "qq", pid: 3, fd: 4, exe: "/opt/QQ/qq" }] }),
    // ④ 无人认领
    entry({ port: 9999 }),
  ];
  const owners = new Map([["/opt/QQ/qq", "linuxqq"]]);

  const apps = buildApps({ launchers, registry, projects: [blog], owners, assignments: new Map() });

  const blogApp = apps.find((a) => a.name === "Blog App");
  assert.equal(blogApp?.projectId, 7);
  assert.equal(blogApp?.dir, "/home/wing/Projects/blog");
  assert.deepEqual(blogApp?.ports.map((p) => p.port), [3000]);
  assert.deepEqual(blogApp?.ui, ["gui", "web"]); // 有监听端口 → 兼为 web

  const chromium = apps.find((a) => a.name === "Chromium");
  assert.deepEqual(chromium?.ports.map((p) => p.port), [46107]);

  const qq = apps.find((a) => a.name === "QQ");
  assert.deepEqual(qq?.ports.map((p) => p.port), [4001]);
  assert.equal(qq?.package, "linuxqq");
  assert.equal(qq?.running, true);

  // 无人认领的端口不产生应用；也不会有 ports 归属到它
  assert.equal(apps.flatMap((a) => a.ports).some((p) => p.port === 9999), false);
});

test("buildApps：只有监听中的端口才为项目新建 Web 应用", () => {
  const blog = project({ id: 5, name: "blog" });
  const idle: RegistryEntry = entry({
    port: 4444,
    status: "idle",
    claim: {
      id: 2, port: 4444, protocol: "tcp", purpose: "x", description: "",
      projectId: 5, unit: null, source: "manual", createdAt: 0, updatedAt: 0,
    },
  });
  // 仅 idle：不为项目新建应用
  assert.deepEqual(
    buildApps({ launchers: [], registry: [idle], projects: [blog], owners: new Map(), assignments: new Map() }),
    [],
  );

  // 有监听端口时：新建 Web 应用，且 idle 的登记作为"未运行"端口挂上去
  const live = entry({ port: 5180, status: "unclaimed", suggestion: { purpose: "blog", description: "", source: "project", projectId: 5, projectName: "blog", projectPath: null, unit: null } });
  const apps = buildApps({ launchers: [], registry: [live, idle], projects: [blog], owners: new Map(), assignments: new Map() });
  assert.equal(apps.length, 1);
  assert.equal(apps[0]?.id, "project:5");
  assert.deepEqual(apps[0]?.ui, ["web"]);
  assert.deepEqual(apps[0]?.ports.map((p) => `${p.port}:${p.listening}`), ["4444:false", "5180:true"]);
  assert.equal(apps[0]?.running, true);
  // 未登记（推断）端口标记为 suggested
  assert.equal(apps[0]?.ports.find((p) => p.port === 5180)?.suggested, true);
});

test("appStats：统计各维度", () => {
  const stats = appStats([
    { id: "a", name: "A", ui: ["gui"], exec: "/x", dir: null, package: "p", projectId: null, projectName: null, assignedProjectId: null, launchers: [], ports: [], running: false },
    { id: "b", name: "B", ui: ["gui"], exec: "/y", dir: null, package: null, projectId: null, projectName: null, assignedProjectId: null, launchers: [], ports: [], running: true },
    { id: "c", name: "C", ui: ["web"], exec: null, dir: null, package: null, projectId: 1, projectName: "c", assignedProjectId: null, launchers: [], ports: [], running: true },
  ]);
  assert.deepEqual(stats, { apps: 3, gui: 2, web: 1, packaged: 1, unmanaged: 1, running: 2 });
});

// ---------------------------------------------------------------------------
// desktop 指派（持久化：path → project_id）
// ---------------------------------------------------------------------------

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

/** 直接调用 apps 路由处理器（跳过 HTTP 层）。 */
async function callRoute(
  db: ReturnType<typeof freshDb>,
  method: string,
  path: string,
  body?: unknown,
) {
  for (const route of appRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, path);
    if (params) return await route.handler({ db, body, params } as never);
  }
  throw new Error(`无匹配路由：${method} ${path}`);
}

test("desktop 指派仓储：upsert 幂等 / map / 解除 / 项目删除后落空", () => {
  const db = freshDb();
  const blog = createProject(db, { name: "blog", path: "/home/wing/Projects/blog" });
  const path = "/home/wing/.local/share/applications/blog.desktop";

  assert.equal(store.assignmentMap(db).size, 0);
  store.upsertAssignment(db, path, blog.id);
  store.upsertAssignment(db, path, blog.id); // 幂等：自然键 path
  assert.equal(store.listAssignments(db).length, 1);
  assert.equal(store.assignmentMap(db).get(path), blog.id);

  assert.equal(store.deleteAssignments(db, [path]), 1);
  assert.equal(store.assignmentMap(db).size, 0);

  // 项目被删：ON DELETE SET NULL → 指派落空（行还在，只是没有归属）
  store.upsertAssignment(db, path, blog.id);
  deleteProject(db, blog.id);
  assert.equal(store.assignmentMap(db).size, 0);
  assert.equal(store.listAssignments(db).length, 1);
  assert.equal(store.listAssignments(db)[0]?.projectId, null);
});

test("buildApps：手工指派覆盖 exe 推导，并继承该项目端口", () => {
  const blog = project({ id: 7, name: "blog", path: "/home/wing/Projects/blog" });
  const other = project({ id: 8, name: "other", path: "/home/wing/other" });
  const app = launcher({
    path: "/usr/share/applications/mine.desktop",
    name: "Mine",
    exec: "/home/wing/Projects/blog/x",
  });

  // 未指派：按 exe 落在 blog 目录内推导出 blog(7)
  const derived = buildApps({
    launchers: [app],
    registry: [],
    projects: [blog, other],
    owners: new Map(),
    assignments: new Map(),
  });
  assert.equal(derived[0]?.projectId, 7);
  assert.equal(derived[0]?.assignedProjectId, null);

  // 手工指派到 other(8)：覆盖推导，且 other 的端口挂到这条应用（GUI + Web）
  const registry = [
    entry({
      port: 9999,
      status: "matched",
      claim: {
        id: 9, port: 9999, protocol: "tcp", purpose: "other svc", description: "",
        projectId: 8, unit: null, source: "manual", createdAt: 0, updatedAt: 0,
      },
    }),
  ];
  const assigned = buildApps({
    launchers: [app],
    registry,
    projects: [blog, other],
    owners: new Map(),
    assignments: new Map([[app.path, 8]]),
  });
  assert.equal(assigned.length, 1);
  assert.equal(assigned[0]?.projectId, 8);
  assert.equal(assigned[0]?.projectName, "other");
  assert.equal(assigned[0]?.assignedProjectId, 8);
  assert.deepEqual(assigned[0]?.ui, ["gui", "web"]);
  assert.deepEqual(assigned[0]?.ports.map((p) => p.port), [9999]);
});

test("POST /api/apps/assign：校验、落库与解除", async () => {
  const db = freshDb();
  const blog = createProject(db, { name: "blog" });
  const path = "/home/wing/.local/share/applications/mine.desktop";

  const created = await callRoute(db, "POST", "/api/apps/assign", { paths: [path], projectId: blog.id });
  assert.equal(created.status, 201);
  assert.equal(store.assignmentMap(db).get(path), blog.id);

  // 单个 path 的简写
  await callRoute(db, "POST", "/api/apps/assign", { path, projectId: blog.id });
  assert.equal(store.assignmentMap(db).get(path), blog.id);

  // 解除（projectId=null）
  const cleared = await callRoute(db, "POST", "/api/apps/assign", { paths: [path], projectId: null });
  assert.equal((cleared.body as { removed: number }).removed, 1);
  assert.equal(store.assignmentMap(db).size, 0);

  // 非法输入一律 400
  for (const body of [
    {},
    { paths: [], projectId: blog.id },
    { paths: ["relative/x.desktop"], projectId: blog.id },
    { paths: ["/tmp/not-a-desktop.txt"], projectId: blog.id },
    { paths: [path], projectId: 999 }, // 项目不存在
    { paths: [path], projectId: -1 },
  ]) {
    const res = await callRoute(db, "POST", "/api/apps/assign", body);
    assert.equal(res.status, 400, `应拒绝：${JSON.stringify(body)}`);
  }
});
