import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { listTables, migrate, openDatabase, userVersion } from "../src/core/db.ts";
import { matchPath } from "../src/core/router.ts";
import { unmanagedServiceModule } from "../src/modules/unmanaged-services/index.ts";
import {
  buildInventory,
  classifyState,
  matchRunning,
  portsFor,
} from "../src/modules/unmanaged-services/model.ts";
import { unmanagedServiceRoutes } from "../src/modules/unmanaged-services/routes.ts";
import {
  activeRoots,
  defaultRoots,
  detectEntrypoints,
  inspectService,
  looksLikeLauncher,
  scanServices,
  type ServiceFacts,
} from "../src/modules/unmanaged-services/scan.ts";
import * as store from "../src/modules/unmanaged-services/store.ts";
import type { PortEntry } from "../src/modules/ports/types.ts";
import type { ServiceRecord } from "../src/modules/unmanaged-services/types.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "sysmgr-unmanaged-services-"));
}

function facts(over: Partial<ServiceFacts> = {}): ServiceFacts {
  return {
    entries: 0,
    sample: [],
    entrypoints: [],
    runtime: { hasVenv: false, venvs: [] },
    configs: [],
    manifests: [],
    ...over,
  };
}

function record(over: Partial<ServiceRecord> = {}): ServiceRecord {
  return {
    id: 1,
    path: "/x",
    note: "",
    startHint: "",
    projectId: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function service(path: string) {
  return { path, name: path.split("/").pop() ?? path, source: "~/Service" };
}

// ---------------------------------------------------------------------------
// 白名单根与扫描
// ---------------------------------------------------------------------------

test("defaultRoots：只看 ~/Service；activeRoots 可被环境变量整体替换", () => {
  const roots = defaultRoots("/home/wing");
  assert.equal(roots.length, 1);
  assert.equal(roots[0]?.path, "/home/wing/Service");
  assert.equal(roots[0]?.label, "~/Service");

  const previous = process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS;
  process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS = "/a:/b";
  try {
    assert.deepEqual(
      activeRoots("/home/wing").map((r) => r.path),
      ["/a", "/b"],
    );
  } finally {
    if (previous === undefined) delete process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS;
    else process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS = previous;
  }
});

test("scanServices：只取下一层子目录（跳隐藏、跳文件），根不存在标记 exists=false", () => {
  const root = tmp();
  mkdirSync(join(root, "funasr"));
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, "README.md"), "");

  const result = scanServices([
    { path: root, label: "~/Service" },
    { path: join(root, "nope"), label: "~/nope" },
  ]);
  assert.deepEqual(result.services.map((s) => s.name), ["funasr"]);
  assert.equal(result.roots[0]?.exists, true);
  assert.equal(result.roots[1]?.exists, false);
});

test("scanServices：同一根出现两次合并为一条根状态", () => {
  const root = tmp();
  mkdirSync(join(root, "svc"));
  const result = scanServices([
    { path: root, label: "~/Service" },
    { path: root, label: "~/Service" },
  ]);
  assert.equal(result.roots.length, 1);
  assert.equal(result.services.length, 1);
});

// ---------------------------------------------------------------------------
// 入口探测
// ---------------------------------------------------------------------------

test("looksLikeLauncher：只认像启动入口的名字", () => {
  assert.equal(looksLikeLauncher("start.sh"), true);
  assert.equal(looksLikeLauncher("serve_api.py"), true);
  assert.equal(looksLikeLauncher("main.py"), true);
  assert.equal(looksLikeLauncher("test_openai_api.py"), true); // 含 api
  assert.equal(looksLikeLauncher("requirements.txt"), false);
  assert.equal(looksLikeLauncher("nginx.conf"), false);
});

test("detectEntrypoints：脚本 / npm / compose / 可执行", () => {
  const dir = tmp();
  writeFileSync(join(dir, "start.sh"), "#!/bin/sh\n");
  writeFileSync(join(dir, "test_openai_api.py"), "");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { start: "node .", build: "tsc" } }));
  writeFileSync(join(dir, "docker-compose.yml"), "");
  const exe = join(dir, "run-server");
  writeFileSync(exe, "binary");
  chmodSync(exe, 0o755);

  const entries = detectEntrypoints(dir, [
    "start.sh",
    "test_openai_api.py",
    "package.json",
    "docker-compose.yml",
    "run-server",
  ]);
  const commands = entries.map((e) => e.command).sort();
  assert.deepEqual(commands, [
    "./run-server",
    "bash start.sh",
    "docker compose -f docker-compose.yml up",
    "npm run build",
    "npm run start",
    "python test_openai_api.py",
  ]);
  const start = entries.find((e) => e.command === "bash start.sh");
  assert.equal(start?.kind, "shell");
  assert.equal(start?.likely, true);
  const npmBuild = entries.find((e) => e.command === "npm run build");
  assert.equal(npmBuild?.likely, false);
});

test("detectEntrypoints：非可执行文件不当入口；坏 package.json 不报错", () => {
  const dir = tmp();
  writeFileSync(join(dir, "notes.txt"), "hello");
  writeFileSync(join(dir, "package.json"), "{ 这不是 JSON");
  const entries = detectEntrypoints(dir, ["notes.txt", "package.json"]);
  assert.deepEqual(entries, []);
});

// ---------------------------------------------------------------------------
// 事实快照：内容 / 运行时 / 配置 / 清单
// ---------------------------------------------------------------------------

test("inspectService：样例不含隐藏项；认出 venv / 配置 / 依赖清单", () => {
  const dir = tmp();
  mkdirSync(join(dir, ".venv"));
  writeFileSync(join(dir, ".venv", "pyvenv.cfg"), "home = /usr/bin\n");
  writeFileSync(join(dir, ".env"), "TOKEN=x");
  writeFileSync(join(dir, "requirements.lock.txt"), "torch\n");
  writeFileSync(join(dir, "test_openai_api.py"), "");
  writeFileSync(join(dir, "README.md"), "");

  const observed = inspectService(dir);
  assert.ok(observed);
  assert.equal(observed?.runtime.hasVenv, true);
  assert.deepEqual(observed?.runtime.venvs, [".venv"]);
  assert.ok(observed?.manifests.includes("requirements.lock.txt"));
  assert.ok(observed?.configs.includes(".env"));
  assert.ok(observed?.entrypoints.some((e) => e.command === "python test_openai_api.py"));
  // 顶层可见项样例不含隐藏项
  assert.equal(observed?.sample.includes(".venv"), false);
  assert.ok(observed?.sample.includes("README.md"));
});

test("inspectService：目录本身就是 venv（顶层 pyvenv.cfg）", () => {
  const dir = tmp();
  writeFileSync(join(dir, "pyvenv.cfg"), "home = /usr/bin\n");
  mkdirSync(join(dir, "bin"));
  const observed = inspectService(dir);
  assert.equal(observed?.runtime.hasVenv, true);
  assert.deepEqual(observed?.runtime.venvs, ["."]);
});

test("inspectService：读不到的目录返回 null", () => {
  assert.equal(inspectService(join(tmp(), "missing")), null);
});

// ---------------------------------------------------------------------------
// 运行态与端口
// ---------------------------------------------------------------------------

test("matchRunning：exe 与 cwd 都要看，无关进程不误伤", () => {
  const candidates = [service("/home/wing/Service/funasr"), service("/home/wing/Service/faster-whisper")];
  const running = matchRunning(candidates, [
    // venv 里的解释器：exe 路径落在服务目录内
    { exe: "/home/wing/Service/funasr/.venv/bin/python" },
    // 直接跑 python 的：只能靠 cwd 认出来
    { exe: "/usr/bin/python", cwd: "/home/wing/Service/faster-whisper" },
    // 无关
    { exe: "/usr/bin/bash", cwd: "/tmp" },
  ]);
  assert.deepEqual([...running].sort(), [
    "/home/wing/Service/faster-whisper",
    "/home/wing/Service/funasr",
  ]);
});

test("portsFor：只认落在该服务目录里的进程", () => {
  const entries: PortEntry[] = [
    {
      protocol: "tcp",
      state: "LISTEN",
      address: "127.0.0.1",
      port: 8000,
      peer: "",
      scope: "loopback",
      processes: [{ name: "python", pid: 1, fd: 3, exe: "/home/wing/Service/funasr/.venv/bin/python" }],
    },
    {
      protocol: "tcp",
      state: "LISTEN",
      address: "0.0.0.0",
      port: 8080,
      peer: "",
      scope: "any",
      processes: [{ name: "other", pid: 2, fd: 3, exe: "/usr/bin/other" }],
    },
  ];
  assert.deepEqual(portsFor("/home/wing/Service/funasr", entries), [
    { port: 8000, protocol: "tcp", scope: "loopback" },
  ]);
  assert.deepEqual(portsFor("/home/wing/Service/none", entries), []);
});

test("classifyState：运行中 > 有入口 > 没线索", () => {
  assert.equal(classifyState(true, 0).state, "running");
  assert.equal(classifyState(false, 2).state, "stopped");
  assert.equal(classifyState(false, 0).state, "unknown");
  assert.match(classifyState(false, 2).reason, /2 个可能的启动入口/);
});

// ---------------------------------------------------------------------------
// 组装清单
// ---------------------------------------------------------------------------

test("buildInventory：统计、排序与库里记录合并", () => {
  const scan = {
    services: [
      service("/home/wing/Service/faster-whisper"),
      service("/home/wing/Service/funasr"),
      service("/home/wing/Service/mystery"),
    ],
    roots: [],
    warnings: [],
  };
  const records = new Map([
    ["/home/wing/Service/funasr", record({ path: "/home/wing/Service/funasr", note: "ASR 服务", projectId: 3 })],
  ]);
  const factsMap = new Map<string, ServiceFacts>([
    ["/home/wing/Service/funasr", facts({ entrypoints: [{ path: "a.py", kind: "python", command: "python a.py", likely: true }] })],
    ["/home/wing/Service/faster-whisper", facts({ entrypoints: [{ path: "b.py", kind: "python", command: "python b.py", likely: false }] })],
  ]);

  const { items, stats } = buildInventory({
    scan,
    records,
    facts: factsMap,
    running: new Set(["/home/wing/Service/faster-whisper"]),
    ports: new Map([["/home/wing/Service/faster-whisper", [{ port: 9000, protocol: "tcp", scope: "loopback" }]]]),
    projects: [{ id: 3, name: "funasr", path: "/home/wing/Projects/funasr" }],
  });

  assert.equal(stats.total, 3);
  assert.equal(stats.running, 1);
  assert.equal(stats.stopped, 1);
  assert.equal(stats.unknown, 1);
  assert.equal(stats.pending, 2);
  assert.equal(stats.recorded, 1);

  // 运行中排最前；其余按名称
  assert.deepEqual(items.map((i) => i.name), ["faster-whisper", "funasr", "mystery"]);

  const fw = items[0];
  assert.equal(fw?.state, "running");
  assert.deepEqual(fw?.ports, [{ port: 9000, protocol: "tcp", scope: "loopback" }]);

  const funasr = items.find((i) => i.name === "funasr");
  assert.equal(funasr?.state, "stopped");
  assert.equal(funasr?.note, "ASR 服务");
  assert.equal(funasr?.projectId, 3);
  assert.equal(funasr?.projectName, "funasr");
  assert.equal(funasr?.recorded, true);

  const mystery = items.find((i) => i.name === "mystery");
  assert.equal(mystery?.state, "unknown");
  assert.equal(mystery?.recorded, false);
});

// ---------------------------------------------------------------------------
// 仓储：稀疏挂靠表
// ---------------------------------------------------------------------------

test("store：写入 / 合并 / 三列全空时自动删行（回到未记录）", () => {
  const db = freshDb();
  const path = "/home/wing/Service/funasr";

  assert.equal(store.upsertRecord(db, path, { note: "ASR 服务" })?.note, "ASR 服务");
  assert.equal(store.listRecords(db).length, 1);

  // 只改启动方式，不覆盖备注
  store.upsertRecord(db, path, { startHint: "python test_openai_api.py" });
  const merged = store.getRecord(db, path);
  assert.equal(merged?.note, "ASR 服务");
  assert.equal(merged?.startHint, "python test_openai_api.py");

  // 清空备注 → 还有启动方式 → 行保留
  store.upsertRecord(db, path, { note: "" });
  assert.equal(store.getRecord(db, path)?.note, "");

  // 三列全空 → 行消失
  assert.equal(store.upsertRecord(db, path, { startHint: "" }), null);
  assert.equal(store.listRecords(db).length, 0);
});

test("store：删除项目会解除归属，但保留备注", () => {
  const db = freshDb();
  db.exec("INSERT INTO project(id,name,created_at,updated_at) VALUES(1,'p',0,0)");
  store.upsertRecord(db, "/a", { note: "留着", projectId: 1 });

  db.exec("DELETE FROM project WHERE id=1");
  const after = store.getRecord(db, "/a");
  assert.equal(after?.projectId, null);
  assert.equal(after?.note, "留着");
});

// ---------------------------------------------------------------------------
// 迁移
// ---------------------------------------------------------------------------

test("迁移 005：schemaVersion=5，unmanaged_service 表存在且 path 唯一", () => {
  const db = freshDb();
  assert.equal(userVersion(db), 5);
  assert.ok(listTables(db).includes("unmanaged_service"));

  db.exec("INSERT INTO unmanaged_service(path,note,start_hint,created_at,updated_at) VALUES('/x','a','b',0,0)");
  assert.throws(() =>
    db.exec("INSERT INTO unmanaged_service(path,note,start_hint,created_at,updated_at) VALUES('/x','c','d',0,0)"),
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
  for (const route of unmanagedServiceRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, url.pathname);
    if (params) return await route.handler({ db, body: options.body, params, url } as never);
  }
  throw new Error(`无匹配路由：${method} ${path}`);
}

test("routes：associate 校验路径与项目，备注/启动方式/归属可分别改", async () => {
  const db = freshDb();
  const dir = tmp();
  db.exec("INSERT INTO project(id,name,created_at,updated_at) VALUES(1,'p',0,0)");

  assert.equal((await call(db, "POST", "/api/unmanaged-services/associate", { body: { path: "/no/such", note: "x" } })).status, 404);
  assert.equal((await call(db, "POST", "/api/unmanaged-services/associate", { body: { path: "relative", note: "x" } })).status, 400);
  assert.equal((await call(db, "POST", "/api/unmanaged-services/associate", { body: { path: dir, projectId: 999 } })).status, 404);
  assert.equal((await call(db, "POST", "/api/unmanaged-services/associate", { body: { path: dir, projectId: "x" } })).status, 400);

  await call(db, "POST", "/api/unmanaged-services/associate", {
    body: { path: dir, note: "用途", startHint: "python test.py", projectId: 1 },
  });
  let rec = store.getRecord(db, dir);
  assert.equal(rec?.note, "用途");
  assert.equal(rec?.startHint, "python test.py");
  assert.equal(rec?.projectId, 1);

  // 只改启动方式，其他保持
  await call(db, "POST", "/api/unmanaged-services/associate", { body: { path: dir, startHint: "改了" } });
  rec = store.getRecord(db, dir);
  assert.equal(rec?.note, "用途");
  assert.equal(rec?.startHint, "改了");
});

test("routes：详情默认**不**算大小，?size=1 才算（du 可能很慢）", async () => {
  const db = freshDb();
  const root = tmp();
  const dir = join(root, "svc");
  mkdirSync(dir);
  writeFileSync(join(dir, "a.bin"), Buffer.alloc(8192));

  const previous = process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS;
  process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS = root;
  try {
    const plain = await call(db, "GET", "/api/unmanaged-services/item", { query: `?path=${dir}` });
    assert.equal((plain.body as { sizeBytes: number | null }).sizeBytes, null);

    const sized = await call(db, "GET", "/api/unmanaged-services/item", { query: `?path=${dir}&size=1` });
    const size = (sized.body as { sizeBytes: number | null }).sizeBytes;
    assert.ok(typeof size === "number" && size > 0, `sizeBytes=${size}`);
  } finally {
    if (previous === undefined) delete process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS;
    else process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS = previous;
  }
});

test("routes：DELETE /record 不做存在性校验（给已删除目录收尾）", async () => {
  const db = freshDb();
  store.upsertRecord(db, "/gone/dir", { note: "x" });

  const removed = await call(db, "DELETE", "/api/unmanaged-services/record", { query: "?path=/gone/dir" });
  assert.equal((removed.body as { deleted: boolean }).deleted, true);
  assert.equal(store.listRecords(db).length, 0);

  assert.equal((await call(db, "DELETE", "/api/unmanaged-services/record", { query: "?path=relative" })).status, 400);
  assert.equal((await call(db, "DELETE", "/api/unmanaged-services/record")).status, 400);
});

// ---------------------------------------------------------------------------
// 模块契约
// ---------------------------------------------------------------------------

test("unmanaged-services 不声明 requiresRoot 动作（只读观察，不启停服务）", () => {
  assert.equal(unmanagedServiceModule.id, "unmanaged-services");
  assert.equal(unmanagedServiceModule.actions, undefined);
  assert.ok(unmanagedServiceModule.routes.length >= 4);
});

test("unmanaged-services 路由段数互不遮蔽", () => {
  assert.equal(matchPath("/api/unmanaged-services/inventory", "/api/unmanaged-services/item"), null);
  assert.ok(matchPath("/api/unmanaged-services/item", "/api/unmanaged-services/item"));
  assert.equal(matchPath("/api/unmanaged-services/item", "/api/unmanaged-services/item/x"), null);
});
