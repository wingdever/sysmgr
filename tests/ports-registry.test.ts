import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import * as repo from "../src/modules/ports/registry.ts";
import * as projects from "../src/modules/projects/store.ts";
import { buildRegistry, mergeByPort, registryStats } from "../src/modules/ports/reconcile.ts";
import { matchProjectByCwd, suggestPurpose } from "../src/modules/ports/suggest.ts";
import type { PortEntry } from "../src/modules/ports/types.ts";
import type { Project } from "../src/modules/projects/types.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

function entry(port: number, over: Partial<PortEntry> = {}): PortEntry {
  return {
    protocol: "tcp",
    state: "LISTEN",
    address: "127.0.0.1",
    port,
    peer: "0.0.0.0:*",
    scope: "loopback",
    processes: [],
    ...over,
  };
}

const project: Project = {
  id: 1,
  name: "blog",
  description: "",
  path: "/home/wing/Projects/blog",
  createdAt: 0,
  updatedAt: 0,
};

test("002 迁移：known_port 已种子化，port_claim 增加 purpose 列", () => {
  const db = freshDb();
  const known = repo.findKnownPort(db, "tcp", 5432);
  assert.equal(known?.name, "postgresql");
  assert.equal(repo.findKnownPort(db, "udp", 53)?.name, "dns");
  // 列存在即可写入/读回
  const claim = repo.upsertClaim(db, { port: 8080, protocol: "tcp", purpose: "博客前端" });
  assert.equal(claim.purpose, "博客前端");
  assert.equal(claim.source, "manual");
});

test("upsertClaim 幂等：同一 (port,protocol) 更新而非新增", () => {
  const db = freshDb();
  repo.upsertClaim(db, { port: 3000, protocol: "tcp", purpose: "旧名" });
  const again = repo.upsertClaim(db, { port: 3000, protocol: "tcp", purpose: "新名", source: "suggested" });
  assert.equal(again.purpose, "新名");
  assert.equal(again.source, "suggested");
  assert.equal(repo.listClaims(db).length, 1);
});

test("deleteClaim 按自然键删除", () => {
  const db = freshDb();
  repo.upsertClaim(db, { port: 5000, protocol: "tcp", purpose: "x" });
  assert.equal(repo.deleteClaim(db, "tcp", 5000), true);
  assert.equal(repo.deleteClaim(db, "tcp", 5000), false);
  assert.equal(repo.listClaims(db).length, 0);
});

test("getClaim 兼容 protocol='both'", () => {
  const db = freshDb();
  repo.upsertClaim(db, { port: 53, protocol: "both", purpose: "DNS" });
  assert.equal(repo.getClaim(db, "tcp", 53)?.purpose, "DNS");
  assert.equal(repo.getClaim(db, "udp", 53)?.purpose, "DNS");
});

test("matchProjectByCwd 取最长前缀且要求路径边界", () => {
  const projects: Project[] = [
    { ...project, id: 1, name: "blog", path: "/home/wing/Projects/blog" },
    { ...project, id: 2, name: "blog-web", path: "/home/wing/Projects/blog/web" },
  ];
  assert.equal(matchProjectByCwd("/home/wing/Projects/blog/src", projects)?.name, "blog");
  // 更具体的路径优先
  assert.equal(matchProjectByCwd("/home/wing/Projects/blog/web/app", projects)?.name, "blog-web");
  // 边界：blogger 不应命中 blog
  assert.equal(matchProjectByCwd("/home/wing/Projects/blogger", projects), null);
  assert.equal(matchProjectByCwd(undefined, projects), null);
});

test("suggestPurpose 优先级：项目 > 常见端口 > 进程", () => {
  const withProject = suggestPurpose({
    entry: entry(8080, { processes: [{ name: "node", pid: 1, fd: 3, cwd: "/home/wing/Projects/blog" }] }),
    known: { port: 8080, protocol: "tcp", name: "http-proxy", description: "HTTP 备用" },
    project,
  });
  assert.equal(withProject.source, "project");
  assert.equal(withProject.purpose, "blog");

  const withKnown = suggestPurpose({ entry: entry(5432), known: { port: 5432, protocol: "tcp", name: "postgresql", description: "PostgreSQL" }, project: null });
  assert.equal(withKnown.source, "known-port");
  assert.equal(withKnown.purpose, "postgresql");

  const withProc = suggestPurpose({
    entry: entry(9999, { processes: [{ name: "python3", pid: 2, fd: 3, cmdline: "python3 -m http.server 9999" }] }),
    known: null,
    project: null,
  });
  assert.equal(withProc.source, "process");
  assert.match(withProc.purpose, /http\.server/);

  const none = suggestPurpose({ entry: entry(9998), known: null, project: null });
  assert.equal(none.source, "none");
  assert.equal(none.purpose, "");
});

test("mergeByPort 归并同端口的多个套接字（IPv4/IPv6）并合并进程", () => {
  const merged = mergeByPort([
    entry(3702, { address: "0.0.0.0", scope: "any", processes: [{ name: "wsdd", pid: 1, fd: 3 }] }),
    entry(3702, { address: "::", scope: "any", processes: [{ name: "wsdd", pid: 1, fd: 4 }] }),
    entry(3702, { address: "127.0.0.1", scope: "loopback" }),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.scope, "any");
  assert.equal(merged[0]?.address, "0.0.0.0, ::, 127.0.0.1");
  assert.equal(merged[0]?.processes.length, 2); // fd 3 与 4 都保留
});

test("buildRegistry 生成三态并对账", () => {
  const db = freshDb();
  repo.upsertClaim(db, { port: 8080, protocol: "tcp", purpose: "已登记的" });   // matched
  repo.upsertClaim(db, { port: 4444, protocol: "tcp", purpose: "没在跑" });     // idle
  projects.ensureProject(db, { name: "blog", path: "/home/wing/Projects/blog" });

  const entries: PortEntry[] = [
    entry(8080), // 已登记
    entry(22, { address: "0.0.0.0", scope: "any" }), // 未登记
    entry(5199, { processes: [{ name: "python3", pid: 9, fd: 3, cwd: "/home/wing/Projects/blog/src" }] }), // 未登记→项目建议
  ];
  const registry = buildRegistry(db, entries);

  const byKey = new Map(registry.map((e) => [`${e.protocol}:${e.port}`, e]));
  assert.equal(byKey.get("tcp:8080")?.status, "matched");
  assert.equal(byKey.get("tcp:8080")?.claim?.purpose, "已登记的");

  const port22 = byKey.get("tcp:22");
  assert.equal(port22?.status, "unclaimed");
  assert.equal(port22?.suggestion?.purpose, "ssh"); // 来自 known_port

  const port5199 = byKey.get("tcp:5199");
  assert.equal(port5199?.suggestion?.source, "project");
  assert.equal(port5199?.suggestion?.purpose, "blog");

  const idle = byKey.get("tcp:4444");
  assert.equal(idle?.status, "idle");
  assert.equal(idle?.processes.length, 0);

  const stats = registryStats(registry);
  assert.deepEqual(stats, { listening: 3, matched: 1, unclaimed: 2, idle: 1 });
});
