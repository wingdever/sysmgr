import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import { matchPath } from "../src/core/router.ts";
import { projectRoutes } from "../src/modules/projects/routes.ts";
import { portRoutes } from "../src/modules/ports/routes.ts";
import * as store from "../src/modules/projects/store.ts";
import * as ports from "../src/modules/ports/registry.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

/** 直接调用模块路由处理器（跳过 HTTP 层）。 */
async function call(
  db: ReturnType<typeof freshDb>,
  method: string,
  path: string,
  options: { body?: unknown } = {},
) {
  for (const route of projectRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, path);
    if (params) {
      return await route.handler({ db, body: options.body, params } as never);
    }
  }
  throw new Error(`无匹配路由：${method} ${path}`);
}

test("projects：创建 / 列表 / 读取", async () => {
  const db = freshDb();
  const created = await call(db, "POST", "/api/projects", {
    body: { name: "blog", path: "/home/wing/Projects/blog/", description: "博客" },
  });
  assert.equal(created.status, 201);
  const project = (created.body as { project: { name: string; path: string } }).project;
  assert.equal(project.name, "blog");
  assert.equal(project.path, "/home/wing/Projects/blog"); // 末尾斜杠被规整

  const list = await call(db, "GET", "/api/projects");
  assert.equal((list.body as { items: unknown[] }).items.length, 1);

  const one = await call(db, "GET", "/api/projects/1");
  assert.equal((one.body as { project: { id: number } }).project.id, 1);

  assert.equal((await call(db, "GET", "/api/projects/999")).status, 404);
});

test("projects：重名与非法输入被拒", async () => {
  const db = freshDb();
  await call(db, "POST", "/api/projects", { body: { name: "blog" } });

  assert.equal((await call(db, "POST", "/api/projects", { body: { name: "blog" } })).status, 409);
  assert.equal((await call(db, "POST", "/api/projects", { body: { name: "  " } })).status, 400);
  assert.equal(
    (await call(db, "POST", "/api/projects", { body: { name: "x", path: "relative/dir" } })).status,
    400,
  );
});

test("projects：更新与改名冲突", async () => {
  const db = freshDb();
  await call(db, "POST", "/api/projects", { body: { name: "a" } });
  await call(db, "POST", "/api/projects", { body: { name: "b" } });

  const updated = await call(db, "PUT", "/api/projects/1", {
    body: { description: "改了", path: "/tmp/a" },
  });
  assert.ok(updated.status === undefined || updated.status === 200);
  const project = (updated.body as { project: { description: string; path: string } }).project;
  assert.equal(project.description, "改了");
  assert.equal(project.path, "/tmp/a");

  assert.equal((await call(db, "PUT", "/api/projects/1", { body: { name: "b" } })).status, 409);
  assert.equal((await call(db, "PUT", "/api/projects/999", { body: { name: "c" } })).status, 404);
});

test("projects：删除项目会把端口登记解除归属（保留登记）", async () => {
  const db = freshDb();
  const created = await call(db, "POST", "/api/projects", { body: { name: "blog" } });
  const projectId = (created.body as { project: { id: number } }).project.id;

  ports.upsertClaim(db, { port: 3000, protocol: "tcp", purpose: "博客", projectId });
  assert.equal(ports.listClaims(db)[0]?.projectId, projectId);

  const deleted = await call(db, "DELETE", `/api/projects/${projectId}`);
  assert.equal((deleted.body as { deleted: boolean }).deleted, true);

  const claim = ports.listClaims(db)[0];
  assert.equal(claim?.port, 3000); // 登记仍在
  assert.equal(claim?.projectId, null); // 归属被置空
});

test("ensureProject 幂等：同名只建一个", () => {
  const db = freshDb();
  const first = store.ensureProject(db, { name: "blog", path: "/home/wing/Projects/blog" });
  const again = store.ensureProject(db, { name: "blog", path: "/other" });
  assert.equal(first.id, again.id);
  assert.equal(store.listProjects(db).length, 1);
});

/** 调用 ports 模块的路由处理器。 */
async function callPorts(
  db: ReturnType<typeof freshDb>,
  method: string,
  path: string,
  options: { body?: unknown } = {},
) {
  for (const route of portRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, path);
    if (params) {
      return await route.handler({ db, body: options.body, params } as never);
    }
  }
  throw new Error(`无匹配路由：${method} ${path}`);
}

test("ports.associate：只改归属，不动用途", async () => {
  const db = freshDb();
  const created = await call(db, "POST", "/api/projects", { body: { name: "blog" } });
  const projectId = (created.body as { project: { id: number } }).project.id;

  // 已登记端口：关联后用途保持不变
  await callPorts(db, "POST", "/api/ports/claim", {
    body: { port: 8080, protocol: "tcp", purpose: "我的服务" },
  });
  const linked = await callPorts(db, "POST", "/api/ports/associate", {
    body: { port: 8080, protocol: "tcp", projectId, purpose: "会被忽略" },
  });
  assert.equal((linked.body as { claim: { purpose: string } }).claim.purpose, "我的服务");
  assert.equal((linked.body as { claim: { projectId: number } }).claim.projectId, projectId);

  // 解除：projectId 置空，用途保留
  const unlinked = await callPorts(db, "POST", "/api/ports/associate", {
    body: { port: 8080, protocol: "tcp", projectId: null },
  });
  assert.equal((unlinked.body as { claim: { projectId: number | null } }).claim.projectId, null);
  assert.equal((unlinked.body as { claim: { purpose: string } }).claim.purpose, "我的服务");

  // 未登记端口：关联时用 purpose 自动建一条
  const fresh = await callPorts(db, "POST", "/api/ports/associate", {
    body: { port: 9999, protocol: "tcp", projectId, purpose: "新服务" },
  });
  assert.equal(fresh.status, 201);
  assert.equal((fresh.body as { claim: { purpose: string } }).claim.purpose, "新服务");

  // 未登记且无 purpose：拒绝
  assert.equal(
    (await callPorts(db, "POST", "/api/ports/associate", { body: { port: 9998, protocol: "tcp", projectId } }))
      .status,
    400,
  );

  // 项目不存在：拒绝
  assert.equal(
    (
      await callPorts(db, "POST", "/api/ports/associate", {
        body: { port: 9997, protocol: "tcp", projectId: 12345, purpose: "x" },
      })
    ).status,
    400,
  );
});
