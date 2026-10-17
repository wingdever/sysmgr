import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { listTables, migrate, openDatabase, userVersion } from "../src/core/db.ts";
import { matchPath } from "../src/core/router.ts";
import { unmanagedModule } from "../src/modules/unmanaged/index.ts";
import { buildInventory, entryPointsFor, matchRunningPaths, portsFor } from "../src/modules/unmanaged/model.ts";
import { unmanagedRoutes } from "../src/modules/unmanaged/routes.ts";
import {
  type ScannedEntry,
  appImageVersion,
  classify,
  defaultRoots,
  detectDirVersion,
  isVenv,
  managerFor,
  matchProject,
  scan,
  sniffDir,
} from "../src/modules/unmanaged/scan.ts";
import * as store from "../src/modules/unmanaged/store.ts";
import type { AppLauncher } from "../src/modules/apps/types.ts";
import type { ContentSniff, UnmanagedRecord } from "../src/modules/unmanaged/types.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "sysmgr-unmanaged-"));
}

function entry(path: string, over: Partial<ScannedEntry> = {}): ScannedEntry {
  return {
    path,
    name: path.split("/").pop() ?? path,
    form: "dir",
    source: "test",
    linkTarget: null,
    ...over,
  };
}

/** 完整的 ContentSniff（默认全是"否"），测试里只覆盖关心的字段。 */
function sniff(over: Partial<ContentSniff> = {}): ContentSniff {
  return {
    entries: 0,
    sample: [],
    allSymlinks: false,
    looksLikeSource: false,
    sourceMarkers: [],
    hasBinDir: false,
    hasExe: false,
    isVenv: false,
    containsVenv: false,
    ...over,
  };
}

function launcher(over: Partial<AppLauncher>): AppLauncher {
  return {
    path: "",
    name: "",
    icon: null,
    categories: [],
    terminal: false,
    noDisplay: false,
    execRaw: "",
    exec: null,
    args: [],
    package: null,
    ...over,
  };
}

function record(over: Partial<UnmanagedRecord>): UnmanagedRecord {
  return {
    id: 1,
    path: "/x",
    verdict: null,
    note: "",
    projectId: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// 归类：证据优先，绝不按目录名猜
// ---------------------------------------------------------------------------

test("classify：pacman 拥有优先于一切（/opt 的教训）", () => {
  const owners = new Map([["/opt/google", "google-chrome"]]);
  const result = classify({
    entry: entry("/opt/google"),
    owners,
    // 故意让"项目/管理器"也命中，验证优先级
    projects: [{ id: 1, name: "google", path: "/opt" }],
    content: null,
  });
  assert.equal(result.kind, "pacman");
  assert.equal(result.owner, "google-chrome");
});

test("classify：命中项目目录（含位于其下），取最长前缀", () => {
  const projects = [
    { id: 1, name: "outer", path: "/home/wing/Software" },
    { id: 2, name: "inner", path: "/home/wing/Projects/sysmgr" },
  ];
  const hit = classify({
    entry: entry("/home/wing/Projects/sysmgr/src"),
    owners: new Map(),
    projects,
    content: null,
  });
  assert.equal(hit.kind, "project");
  assert.equal(hit.owner, "inner");
  assert.equal(hit.projectId, 2);

  // 相邻但不同名的前缀不算命中（SoftwareX ≠ Software）
  const miss = classify({
    entry: entry("/home/wing/SoftwareX"),
    owners: new Map(),
    projects,
    content: null,
  });
  assert.equal(miss.kind, "unmanaged");
});

test("classify：PATH 入口由别的包管理器提供 → toolchain", () => {
  const cases: Array<[string, string, string]> = [
    [
      "/home/wing/.local/bin/js-beautify",
      "/home/wing/.local/lib/node_modules/js-beautify/js/bin/js-beautify.js",
      "npm",
    ],
    [
      "/home/wing/.local/bin/hf",
      "/home/wing/.local/share/pipx/venvs/huggingface-hub/bin/hf",
      "pipx",
    ],
    [
      "/home/wing/.local/bin/python3.13",
      "/home/wing/.local/share/uv/python/cpython-3.13-linux-x86_64-gnu/bin/python3.13",
      "uv",
    ],
    ["/home/wing/.local/bin/tokio-console", "/home/wing/.cargo/bin/tokio-console", "cargo"],
  ];
  for (const [path, target, manager] of cases) {
    const result = classify({
      entry: entry(path, { form: "exec", linkTarget: target }),
      owners: new Map(),
      projects: [],
      content: null,
    });
    assert.equal(result.kind, "toolchain", path);
    assert.equal(result.owner, manager, path);
  }
});

test("managerFor：认不出就给 null（不要硬猜）", () => {
  assert.equal(managerFor(null), null);
  assert.equal(managerFor("/opt/foo/bar"), null);
  assert.equal(managerFor("/home/wing/.qoder-cn/bin/qoderclicn/qoderclicn-1.1.72"), null);
});

test("classify：链接农场不是软件本体；其余归为未托管", () => {
  const farm = classify({
    entry: entry("/home/wing/Software/bin"),
    owners: new Map(),
    projects: [],
    content: sniff({ entries: 3, sample: ["code"], allSymlinks: true }),
  });
  assert.equal(farm.kind, "linkfarm");

  const plain = classify({
    entry: entry("/opt/JLink_Linux_V966_x86_64"),
    owners: new Map(),
    projects: [],
    content: null,
  });
  assert.equal(plain.kind, "unmanaged");
  assert.equal(plain.owner, null);
});

test("matchProject：非匹配返回 null，空路径项目被跳过", () => {
  assert.equal(matchProject("/a/b", []), null);
  assert.equal(matchProject("/a/b", [{ id: 1, name: "root", path: "/" }]), null);
});

// ---------------------------------------------------------------------------
// 内容快照
// ---------------------------------------------------------------------------

test("sniffDir：认链接农场、源码信号、wine 目标", () => {
  const root = tmp();

  // 入口目录的形态：内容全是符号链接
  const farm = join(root, "bin");
  mkdirSync(farm);
  symlinkSync(join(root, "nowhere-a"), join(farm, "a"));
  symlinkSync(join(root, "nowhere-b"), join(farm, "b"));
  const farmSniff = sniffDir(farm);
  assert.equal(farmSniff?.allSymlinks, true);
  assert.equal(farmSniff?.looksLikeSource, false);

  // 源码：package.json 是强信号
  const project = join(root, "proj");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "p", version: "9.9.9" }));
  const projectSniff = sniffDir(project);
  assert.equal(projectSniff?.looksLikeSource, true);
  assert.ok(projectSniff?.sourceMarkers.includes("package.json"));
  assert.equal(projectSniff?.hasBinDir, false);
  assert.deepEqual(detectDirVersion(project), { version: "9.9.9", source: "package.json" });

  // 下载物：一个 .exe，没有源码信号
  const game = join(root, "game");
  mkdirSync(game);
  writeFileSync(join(game, "play.exe"), "");
  const gameSniff = sniffDir(game);
  assert.equal(gameSniff?.hasExe, true);
  assert.equal(gameSniff?.looksLikeSource, false);

  assert.equal(sniffDir(join(root, "missing")), null);
});

test("sniffDir：sample 不含隐藏项，但隐藏项参与标记识别", () => {
  const dir = tmp();
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "visible.txt"), "");
  const sniff = sniffDir(dir);
  assert.deepEqual(sniff?.sample, ["visible.txt"]);
  assert.ok(sniff?.sourceMarkers.includes(".git"));
  assert.equal(sniff?.looksLikeSource, true);
});

test("sniffDir：bin/ 子目录被认出来", () => {
  const dir = tmp();
  mkdirSync(join(dir, "bin"));
  assert.equal(sniffDir(dir)?.hasBinDir, true);
});

test("sniffDir：认出虚拟环境（本目录就是 venv / 里面有 venv）", () => {
  const root = tmp();

  // 本目录就是一个 venv：顶层有 pyvenv.cfg
  const self = join(root, "vllm_env");
  mkdirSync(join(self, "bin"), { recursive: true });
  writeFileSync(join(self, "pyvenv.cfg"), "home = /usr/bin\n");
  assert.equal(isVenv(self), true);
  assert.equal(sniffDir(self)?.isVenv, true);
  assert.equal(sniffDir(self)?.containsVenv, false);

  // 含有 venv：子目录里有 pyvenv.cfg（名字不限：.venv / fwenv / …）
  const holder = join(root, "funasr");
  mkdirSync(join(holder, ".venv", "bin"), { recursive: true });
  writeFileSync(join(holder, ".venv", "pyvenv.cfg"), "home = /usr/bin\n");
  writeFileSync(join(holder, "test.py"), "");
  assert.equal(isVenv(holder), false);
  assert.equal(sniffDir(holder)?.containsVenv, true);

  // 普通目录两样都不是
  const plain = join(root, "plain");
  mkdirSync(plain);
  assert.equal(sniffDir(plain)?.isVenv, false);
  assert.equal(sniffDir(plain)?.containsVenv, false);
});

test("classify：虚拟环境归 venv，不当作未托管软件", () => {
  const result = classify({
    entry: entry("/home/wing/Software/vllm_env"),
    owners: new Map(),
    projects: [],
    content: sniff({ isVenv: true }),
  });
  assert.equal(result.kind, "venv");
  assert.equal(result.owner, "venv");

  // 优先级：项目 > venv（项目目录里的 .venv 仍说"这是项目的"）
  const inProject = classify({
    entry: entry("/home/wing/Projects/asr/.venv"),
    owners: new Map(),
    projects: [{ id: 1, name: "asr", path: "/home/wing/Projects/asr" }],
    content: sniff({ isVenv: true }),
  });
  assert.equal(inProject.kind, "project");
});

// ---------------------------------------------------------------------------
// 版本：只读清单文件 / 文件名，绝不执行 `<bin> --version`
// ---------------------------------------------------------------------------

test("detectDirVersion：Electron 打包应用优先 resources/app/package.json", () => {
  const dir = tmp();
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.0.1" }));
  mkdirSync(join(dir, "resources", "app"), { recursive: true });
  writeFileSync(
    join(dir, "resources", "app", "package.json"),
    JSON.stringify({ name: "Code", version: "1.140.0" }),
  );
  assert.deepEqual(detectDirVersion(dir), {
    version: "1.140.0",
    source: "resources/app/package.json",
  });
});

test("detectDirVersion：缺版本字段 / 坏 JSON / 无文件都返回 null", () => {
  const dir = tmp();
  assert.equal(detectDirVersion(dir), null);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "no-version" }));
  assert.equal(detectDirVersion(dir), null);
  writeFileSync(join(dir, "package.json"), "{ 这不是 JSON");
  assert.equal(detectDirVersion(dir), null);
});

test("appImageVersion：从文件名取版本，取不到就给 null", () => {
  assert.equal(appImageVersion("ZCode-3.14.3-linux-x64.AppImage"), "3.14.3");
  assert.equal(appImageVersion("BaoFlashBrowser-1.1.1-x86_64.AppImage"), "1.1.1");
  assert.equal(appImageVersion("App-2.0.AppImage"), "2.0");
  // 架构标识不能被当成版本
  assert.equal(appImageVersion("JLink_Linux_V966_x86_64.AppImage"), null);
  assert.equal(appImageVersion("tool.AppImage"), null);
});

// ---------------------------------------------------------------------------
// 扫描：有界、不递归
// ---------------------------------------------------------------------------

test("scan：dir 只取下一层子目录（跳隐藏、跳文件）", () => {
  const root = tmp();
  mkdirSync(join(root, "VSCode-linux-x64"));
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, "notes.txt"), "");

  const result = scan([{ path: root, label: "Software", kind: "dir" }]);
  assert.deepEqual(result.entries.map((e) => e.name), ["VSCode-linux-x64"]);
  assert.deepEqual(result.entries.map((e) => e.form), ["dir"]);
  assert.equal(result.roots[0]?.exists, true);
});

test("scan：appimage 只收顶层 *.AppImage 文件", () => {
  const root = tmp();
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "ZCode-3.14.3-linux-x64.AppImage"), "");
  writeFileSync(join(root, "sub", "nested.AppImage"), "");
  writeFileSync(join(root, "readme.md"), "");

  const result = scan([{ path: root, label: "Downloads", kind: "appimage" }]);
  assert.deepEqual(result.entries.map((e) => e.name), ["ZCode-3.14.3-linux-x64.AppImage"]);
  assert.equal(result.entries[0]?.form, "file");
});

test("scan：bin 只收可执行文件（跟随符号链接判断）", () => {
  const root = tmp();
  const real = join(root, "real-tool");
  writeFileSync(real, "#!/bin/sh\n");
  chmodSync(real, 0o755);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "plain"), "not executable");
  writeFileSync(join(bin, "notes.md"), "");
  writeFileSync(join(bin, "exec-tool"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(real, join(bin, "linked"));

  const result = scan([{ path: bin, label: "~/.local/bin", kind: "bin" }]);
  assert.deepEqual(result.entries.map((e) => e.name).sort(), ["exec-tool", "linked"]);
  const linked = result.entries.find((e) => e.name === "linked");
  assert.equal(linked?.form, "exec");
  assert.equal(linked?.linkTarget, real);
});

test("scan：self 根本身即候选；不存在的根标记 exists=false", () => {
  const root = tmp();
  const sdk = join(root, "flutter-sdk");
  mkdirSync(sdk);

  const result = scan([
    { path: sdk, label: "~/flutter-sdk", kind: "self" },
    { path: join(root, "nope"), label: "~/nope", kind: "dir" },
  ]);
  assert.deepEqual(result.entries.map((e) => e.path), [sdk]);
  assert.equal(result.roots[0]?.exists, true);
  assert.equal(result.roots[1]?.exists, false);
});

test("scan：不同根命中同一路径时去重", () => {
  const root = tmp();
  const target = join(root, "Software");
  const candidate = join(target, "VSCode-linux-x64");
  mkdirSync(candidate, { recursive: true });

  const result = scan([
    { path: target, label: "~/Software", kind: "dir" },
    { path: candidate, label: "self", kind: "self" },
  ]);
  assert.equal(result.entries.length, 1);
});

test("scan：同一路径的多个规格合并成一个根状态（界面不重复显示）", () => {
  const root = tmp();
  writeFileSync(join(root, "Tool-1.0.AppImage"), "");

  const result = scan([
    { path: root, label: "~/Software", kind: "dir" },
    { path: root, label: "~/Software", kind: "appimage" },
  ]);
  assert.equal(result.roots.length, 1);
  assert.equal(result.roots[0]?.kind, "dir+appimage");
  assert.deepEqual(result.entries.map((e) => e.name), ["Tool-1.0.AppImage"]);
});

test("默认白名单根：全部是绝对路径，且不含空项", () => {
  const roots = defaultRoots("/home/wing");
  assert.ok(roots.length >= 10);
  for (const root of roots) {
    assert.ok(root.path.startsWith("/"), root.path);
    assert.ok(root.label.length > 0);
  }
  // ~/.local/bin 与 /opt 必须在内（"谁在管"最容易出错的两处）
  assert.ok(roots.some((r) => r.path === "/home/wing/.local/bin"));
  assert.ok(roots.some((r) => r.path === "/opt"));
  assert.ok(roots.some((r) => r.path === "/home/wing/Software" && r.kind === "dir"));
  // ~/Service 已**移出**本模块：它是"未托管服务"，归 unmanaged-services 模块专门管
  assert.equal(roots.some((r) => r.path === "/home/wing/Service"), false);
});

// ---------------------------------------------------------------------------
// 入口与运行态
// ---------------------------------------------------------------------------

test("entryPointsFor：符号链接农场与 .desktop 都算入口", () => {
  const links = [
    {
      link: "/home/wing/Software/bin/code",
      target: "/home/wing/Software/VSCode-linux-x64/bin/code",
    },
    { link: "/home/wing/Software/bin/godot", target: "/home/wing/Software/Godot/Godot.x86_64" },
  ];
  const launchers = [
    launcher({
      path: "/usr/share/applications/code.desktop",
      name: "Code",
      exec: "/home/wing/Software/VSCode-linux-x64/code",
    }),
  ];

  const points = entryPointsFor("/home/wing/Software/VSCode-linux-x64", links, launchers);
  assert.deepEqual(
    points.map((p) => p.path).sort(),
    ["/home/wing/Software/bin/code", "/usr/share/applications/code.desktop"],
  );
  assert.equal(points.filter((p) => p.kind === "desktop")[0]?.label, "Code");

  // 别的目录不受影响（相邻前缀也不算）
  assert.equal(entryPointsFor("/home/wing/Software/Godot", links, launchers).length, 1);
  assert.equal(entryPointsFor("/home/wing/Software/God", links, launchers).length, 0);
});

test("matchRunningPaths：exe 与 cwd 都要看；无关进程不误伤", () => {
  const candidates = [
    entry("/home/wing/Software/VSCode-linux-x64"),
    entry("/home/wing/Software/Godot"),
    entry("/home/wing/.local/bin/hf", {
      form: "exec",
      linkTarget: "/home/wing/.local/share/pipx/venvs/huggingface-hub/bin/hf",
    }),
    entry("/home/wing/Projects/sysmgr"),
  ];
  const running = matchRunningPaths(candidates, [
    // 原生可执行文件：安装根 = 候选本身
    { exe: "/home/wing/Software/VSCode-linux-x64/code" },
    // 深一层也算
    { exe: "/home/wing/Software/Godot/sub/dir/godot" },
    // exec 候选按解析目标匹配
    { exe: "/home/wing/.local/share/pipx/venvs/huggingface-hub/bin/hf" },
    // 解释型软件：exe 是解释器，只能靠 cwd 认出来（sysmgr 自己就是这样）
    { exe: "/usr/bin/node", cwd: "/home/wing/Projects/sysmgr" },
    // 无关
    { exe: "/usr/bin/bash", cwd: "/tmp" },
  ]);
  assert.deepEqual([...running].sort(), [
    "/home/wing/.local/bin/hf",
    "/home/wing/Projects/sysmgr",
    "/home/wing/Software/Godot",
    "/home/wing/Software/VSCode-linux-x64",
  ]);
});

test("portsFor：只认落在该候选里的进程", () => {
  const entries = [
    {
      protocol: "tcp",
      state: "LISTEN",
      address: "127.0.0.1",
      port: 5180,
      peer: "",
      scope: "loopback" as const,
      processes: [{ name: "node", pid: 1, fd: 3, exe: "/home/wing/Projects/sysmgr/bin/node" }],
    },
    {
      protocol: "tcp",
      state: "LISTEN",
      address: "0.0.0.0",
      port: 8080,
      peer: "",
      scope: "any" as const,
      processes: [{ name: "other", pid: 2, fd: 3, exe: "/usr/bin/other" }],
    },
  ];
  const ports = portsFor("/home/wing/Projects/sysmgr", "dir", null, entries);
  assert.deepEqual(ports, [{ port: 5180, protocol: "tcp", scope: "loopback" }]);
});

// ---------------------------------------------------------------------------
// 组装清单
// ---------------------------------------------------------------------------

test("buildInventory：统计、排序与库里结论的合并", () => {
  const scanResult = {
    entries: [
      entry("/opt/QQ"),
      entry("/home/wing/Projects/sysmgr"),
      entry("/home/wing/Software/Godot"),
      entry("/opt/JLink_Linux_V966_x86_64"),
    ],
    roots: [],
    warnings: [],
  };
  const records = new Map([
    ["/home/wing/Software/Godot", record({ path: "/home/wing/Software/Godot", verdict: "keep" })],
  ]);

  const { items, stats } = buildInventory({
    scan: scanResult,
    owners: new Map([["/opt/QQ", "linuxqq"]]),
    projects: [{ id: 7, name: "sysmgr", path: "/home/wing/Projects/sysmgr" }],
    records,
    facts: new Map(),
    entryPoints: new Map(),
    running: new Set(["/home/wing/Software/Godot"]),
  });

  assert.equal(stats.total, 4);
  assert.equal(stats.unmanaged, 2);
  assert.equal(stats.pending, 1); // JLink 还没确认
  assert.equal(stats.keep, 1);
  assert.equal(stats.cleanup, 0);
  assert.equal(stats.excluded, 2); // QQ（pacman）+ sysmgr（项目）

  // 未托管排最前，其次按名称
  assert.deepEqual(items.map((i) => i.name), [
    "Godot",
    "JLink_Linux_V966_x86_64",
    "sysmgr",
    "QQ",
  ]);
  const godot = items[0];
  assert.equal(godot?.verdict, "keep");
  assert.equal(godot?.recorded, true);
  assert.equal(godot?.running, true);
  assert.equal(items[1]?.recorded, false);
  assert.equal(items[1]?.verdict, null);

  // 归类为项目的候选带上推导出的归属名（不是库里的 project_id）
  const sysmgr = items.find((i) => i.name === "sysmgr");
  assert.equal(sysmgr?.kind, "project");
  assert.equal(sysmgr?.owner, "sysmgr");
});

test("buildInventory：exec 候选把自己的解析目标作为入口（揭示软件真正在哪）", () => {
  const { items } = buildInventory({
    scan: {
      entries: [
        entry("/home/wing/.local/bin/qoderclicn", {
          form: "exec",
          linkTarget: "/home/wing/.qoder-cn/bin/qoderclicn/qoderclicn-1.1.72",
        }),
      ],
      roots: [],
      warnings: [],
    },
    owners: new Map(),
    projects: [],
    records: new Map(),
    facts: new Map(),
    entryPoints: new Map(),
    running: new Set(),
  });
  assert.deepEqual(items[0]?.entrypoints, [
    {
      path: "/home/wing/.local/bin/qoderclicn",
      kind: "bin",
      target: "/home/wing/.qoder-cn/bin/qoderclicn/qoderclicn-1.1.72",
      label: null,
    },
  ]);
});

// ---------------------------------------------------------------------------
// 仓储：稀疏挂靠表
// ---------------------------------------------------------------------------

test("store：写入 / 合并 / 三项全空时自动删行（回到未确认）", () => {
  const db = freshDb();
  const path = "/home/wing/Software/Godot";

  assert.equal(store.upsertRecord(db, path, { verdict: "keep" })?.verdict, "keep");
  assert.equal(store.listRecords(db).length, 1);

  // 只改备注，不覆盖结论
  store.upsertRecord(db, path, { note: "Godot 引擎，偶尔用" });
  const merged = store.getRecord(db, path);
  assert.equal(merged?.verdict, "keep");
  assert.equal(merged?.note, "Godot 引擎，偶尔用");

  // 撤销结论：还有备注 → 行保留
  store.upsertRecord(db, path, { verdict: null });
  assert.equal(store.getRecord(db, path)?.verdict, null);

  // 三项全空 → 行消失
  assert.equal(store.upsertRecord(db, path, { note: "" }), null);
  assert.equal(store.listRecords(db).length, 0);
  assert.equal(store.getRecord(db, path), null);
});

test("store：recordMap 建索引；delete 返回布尔", () => {
  const db = freshDb();
  store.upsertRecord(db, "/a", { verdict: "cleanup" });
  store.upsertRecord(db, "/b", { note: "备注" });
  const map = store.recordMap(db);
  assert.equal(map.size, 2);
  assert.equal(map.get("/a")?.verdict, "cleanup");
  assert.equal(store.deleteRecord(db, "/a"), true);
  assert.equal(store.deleteRecord(db, "/a"), false);
});

test("store：删除项目会解除归属，但保留结论与备注", () => {
  const db = freshDb();
  db.exec("INSERT INTO project(id,name,created_at,updated_at) VALUES(1,'p',0,0)");
  store.upsertRecord(db, "/a", { verdict: "keep", note: "留着", projectId: 1 });

  db.exec("DELETE FROM project WHERE id=1");
  const after = store.getRecord(db, "/a");
  assert.equal(after?.projectId, null);
  assert.equal(after?.verdict, "keep");
  assert.equal(after?.note, "留着");
});

// ---------------------------------------------------------------------------
// 迁移
// ---------------------------------------------------------------------------

test("迁移 004：unmanaged 表存在且 verdict 受 CHECK 约束", () => {
  const db = freshDb();
  // 迁移是累积的：应用全部迁移后版本是最新的（此时 005 已加入）
  assert.ok(userVersion(db) >= 4);
  assert.ok(listTables(db).includes("unmanaged"));

  // verdict 只允许 keep/cleanup；NULL 合法（只存了备注）
  assert.throws(() =>
    db.exec("INSERT INTO unmanaged(path,verdict,note,created_at,updated_at) VALUES('/x','bogus','',0,0)"),
  );
  db.exec("INSERT INTO unmanaged(path,verdict,note,created_at,updated_at) VALUES('/x','cleanup','',0,0)");
  db.exec("INSERT INTO unmanaged(path,verdict,note,created_at,updated_at) VALUES('/y',NULL,'备注',0,0)");

  // path 是自然键（UNIQUE）
  assert.throws(() =>
    db.exec("INSERT INTO unmanaged(path,verdict,note,created_at,updated_at) VALUES('/x','keep','',0,0)"),
  );
});

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

async function call(
  db: ReturnType<typeof freshDb>,
  method: string,
  path: string,
  options: { body?: unknown; query?: string } = {},
) {
  const url = new URL(`http://127.0.0.1:5180${path}${options.query ?? ""}`);
  for (const route of unmanagedRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, url.pathname);
    if (params) return await route.handler({ db, body: options.body, params, url } as never);
  }
  throw new Error(`无匹配路由：${method} ${path}`);
}

test("routes：verdict 的取值与路径校验", async () => {
  const db = freshDb();
  const dir = tmp();

  assert.equal(
    (await call(db, "POST", "/api/unmanaged/verdict", { body: { path: dir, verdict: "bogus" } })).status,
    400,
  );
  assert.equal(
    (await call(db, "POST", "/api/unmanaged/verdict", { body: { path: "/no/such/dir", verdict: "keep" } })).status,
    404,
  );
  assert.equal(
    (await call(db, "POST", "/api/unmanaged/verdict", { body: { path: "relative/dir", verdict: "keep" } })).status,
    400,
  );
  assert.equal(
    (await call(db, "POST", "/api/unmanaged/verdict", { body: { path: "/a/../b", verdict: "keep" } })).status,
    400,
  );

  const ok = await call(db, "POST", "/api/unmanaged/verdict", { body: { path: dir, verdict: "cleanup" } });
  assert.equal((ok.body as { record: { verdict: string } }).record.verdict, "cleanup");

  // 撤销：行被自动删除，返回 record=null
  const cleared = await call(db, "POST", "/api/unmanaged/verdict", { body: { path: dir, verdict: null } });
  assert.equal((cleared.body as { record: unknown }).record, null);
  assert.equal(store.listRecords(db).length, 0);
});

test("routes：associate 校验项目存在性，备注与归属可分别改", async () => {
  const db = freshDb();
  const dir = tmp();
  db.exec("INSERT INTO project(id,name,created_at,updated_at) VALUES(1,'p',0,0)");

  assert.equal(
    (await call(db, "POST", "/api/unmanaged/associate", { body: { path: dir, projectId: 999 } })).status,
    404,
  );
  assert.equal(
    (await call(db, "POST", "/api/unmanaged/associate", { body: { path: dir, projectId: "x" } })).status,
    400,
  );

  await call(db, "POST", "/api/unmanaged/associate", { body: { path: dir, projectId: 1, note: "自装" } });
  let record = store.getRecord(db, dir);
  assert.equal(record?.projectId, 1);
  assert.equal(record?.note, "自装");

  // 再改备注，不动归属
  await call(db, "POST", "/api/unmanaged/associate", { body: { path: dir, note: "改了" } });
  record = store.getRecord(db, dir);
  assert.equal(record?.projectId, 1);
  assert.equal(record?.note, "改了");
});

test("routes：register-project 用目录名兜底，登记后即退出未托管清单", async () => {
  const db = freshDb();
  const root = tmp();
  const dir = join(root, "my-tool");
  mkdirSync(dir);

  const created = await call(db, "POST", "/api/unmanaged/register-project", { body: { path: dir } });
  assert.equal(created.status, 201);
  const project = (created.body as { project: { name: string; path: string } }).project;
  assert.equal(project.name, "my-tool");
  assert.equal(project.path, dir);

  // 重名 → 409
  assert.equal(
    (await call(db, "POST", "/api/unmanaged/register-project", { body: { path: dir } })).status,
    409,
  );

  // 文件不能登记为项目
  const file = join(root, "tool.AppImage");
  writeFileSync(file, "");
  assert.equal(
    (await call(db, "POST", "/api/unmanaged/register-project", { body: { path: file } })).status,
    400,
  );
});

test("routes：详情默认**不**算大小，?size=1 才算（du 可能很慢）", async () => {
  const db = freshDb();
  const root = tmp();
  const dir = join(root, "tool");
  mkdirSync(dir);
  writeFileSync(join(dir, "a.bin"), Buffer.alloc(8192));

  const previous = process.env.SYSMGR_UNMANAGED_ROOTS;
  process.env.SYSMGR_UNMANAGED_ROOTS = root; // 让临时目录成为候选
  try {
    const plain = await call(db, "GET", "/api/unmanaged/item", { query: `?path=${dir}` });
    assert.equal(plain.status, undefined);
    assert.equal((plain.body as { sizeBytes: number | null }).sizeBytes, null);

    const sized = await call(db, "GET", "/api/unmanaged/item", { query: `?path=${dir}&size=1` });
    const size = (sized.body as { sizeBytes: number | null }).sizeBytes;
    assert.ok(typeof size === "number" && size > 0, `sizeBytes=${size}`);
  } finally {
    if (previous === undefined) delete process.env.SYSMGR_UNMANAGED_ROOTS;
    else process.env.SYSMGR_UNMANAGED_ROOTS = previous;
  }
});

test("routes：DELETE /record 不做存在性校验（给已删除的目录收尾）", async () => {
  const db = freshDb();
  store.upsertRecord(db, "/gone/dir", { verdict: "cleanup" });

  const removed = await call(db, "DELETE", "/api/unmanaged/record", { query: "?path=/gone/dir" });
  assert.equal((removed.body as { deleted: boolean }).deleted, true);
  assert.equal(store.listRecords(db).length, 0);

  assert.equal(
    (await call(db, "DELETE", "/api/unmanaged/record", { query: "?path=relative" })).status,
    400,
  );
  assert.equal((await call(db, "DELETE", "/api/unmanaged/record")).status, 400);
});

// ---------------------------------------------------------------------------
// 模块契约
// ---------------------------------------------------------------------------

test("unmanaged 不声明 requiresRoot 动作（写操作只碰自己的库与 project 表）", () => {
  assert.equal(unmanagedModule.id, "unmanaged");
  assert.equal(unmanagedModule.actions, undefined);
  assert.ok(unmanagedModule.routes.length >= 5);
});

test("unmanaged 路由段数互不遮蔽（路径用查询参数传递，不进路径段）", () => {
  assert.equal(matchPath("/api/unmanaged/inventory", "/api/unmanaged/item"), null);
  assert.ok(matchPath("/api/unmanaged/item", "/api/unmanaged/item"));
  assert.equal(matchPath("/api/unmanaged/item", "/api/unmanaged/item/x"), null);
});
