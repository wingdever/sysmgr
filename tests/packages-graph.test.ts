import assert from "node:assert/strict";
import { test } from "node:test";
import { matchPath } from "../src/core/router.ts";
import {
  buildIndex,
  buildNeighborhood,
  buildSubgraph,
  depBaseName,
  graphOverview,
  parseInfoBlocks,
  type DepIndex,
} from "../src/modules/packages/graph.ts";
import { packageRoutes } from "../src/modules/packages/routes.ts";

// ---------------------------------------------------------------------------
// 一个合成的 `pacman -Qi` 输出（含：版本约束、虚拟提供 soname、无法归位的 token）
//
//   a ──▶ b ──▶ c            a 还带一个无法归位的 ghostlib
//   d ──▶ b                 （d 对 awk 的依赖由 d 自己提供 → 自环，应丢弃）
// ---------------------------------------------------------------------------

const QI_TEXT = [
  "Name            : a",
  "Version         : 1.0",
  "Depends On      : b  c>=2  ghostlib",
  "Provides        : None",
  "",
  "Name            : b",
  "Version         : 2.0",
  "Depends On      : c",
  "Provides        : virtsonic.so=1-64",
  "",
  "Name            : c",
  "Version         : 3.0",
  "Depends On      : None",
  "Provides        : None",
  "",
  "Name            : d",
  "Version         : 4.0",
  "Depends On      : virtsonic.so=1-64  awk",
  "Provides        : awk",
  "",
].join("\n");

function index(): DepIndex {
  return buildIndex(parseInfoBlocks(QI_TEXT));
}

// ---------------------------------------------------------------------------
// 解析与建索引
// ---------------------------------------------------------------------------

test("depBaseName：去掉版本约束，保留基名", () => {
  assert.equal(depBaseName("binutils>=2.28"), "binutils");
  assert.equal(depBaseName("alsa-lib=1.2.16.1"), "alsa-lib");
  assert.equal(depBaseName("libreadline.so=8-64"), "libreadline.so");
  assert.equal(depBaseName("awk"), "awk");
});

test("parseInfoBlocks：空行分隔的多个信息块", () => {
  const blocks = parseInfoBlocks(QI_TEXT);
  assert.equal(blocks.length, 4);
  assert.deepEqual(
    blocks.map((b) => b["Name"]),
    ["a", "b", "c", "d"],
  );
});

test("buildIndex：两轮归位（版本约束 + 虚拟提供）并统计无法归位者", () => {
  const idx = index();
  assert.deepEqual([...idx.version.keys()], ["a", "b", "c", "d"]);
  // a：b、c 归位；ghostlib 无法归位
  assert.deepEqual(idx.deps.get("a"), ["b", "c"]);
  assert.deepEqual(idx.deps.get("b"), ["c"]);
  assert.deepEqual(idx.deps.get("c"), []);
  // d：virtsonic.so → b（虚拟提供归位）；awk → d 自己提供 → 自环丢弃
  assert.deepEqual(idx.deps.get("d"), ["b"]);
  assert.equal(idx.unresolved, 1);
  // 反向索引
  assert.deepEqual(idx.rdeps.get("b"), ["a", "d"]);
  assert.deepEqual(idx.rdeps.get("c"), ["a", "b"]);
  assert.deepEqual(idx.rdeps.get("a"), []);
});

// ---------------------------------------------------------------------------
// 邻域图
// ---------------------------------------------------------------------------

test("buildNeighborhood：未安装的根返回 null", () => {
  assert.equal(buildNeighborhood(index(), "nope", 1, "both"), null);
});

test("buildNeighborhood：depth=1 双向只看一跳", () => {
  const g = buildNeighborhood(index(), "c", 1, "both");
  assert.ok(g);
  assert.deepEqual(
    g.nodes.map((n) => n.name).sort(),
    ["a", "b", "c"],
  );
  const root = g.nodes.find((n) => n.name === "c");
  assert.equal(root?.side, "root");
  assert.equal(root?.depth, 0);
  assert.equal(g.nodes.find((n) => n.name === "a")?.side, "rdep");
  assert.equal(g.nodes.find((n) => n.name === "b")?.side, "rdep");
  // 含端点都在集合内的边
  assert.deepEqual(
    g.edges
      .map((e) => `${e.from}->${e.to}`)
      .sort(),
    ["a->b", "a->c", "b->c"],
  );
  assert.equal(g.truncated, false);
  assert.equal(g.unresolved, 1);
});

test("buildNeighborhood：depth=2 沿被依赖侧继续展开到 d", () => {
  const g = buildNeighborhood(index(), "c", 2, "both");
  assert.ok(g);
  assert.deepEqual(
    g.nodes.map((n) => n.name).sort(),
    ["a", "b", "c", "d"],
  );
  assert.equal(g.nodes.find((n) => n.name === "d")?.depth, 2);
  assert.equal(g.nodes.find((n) => n.name === "d")?.side, "rdep");
  assert.ok(g.edges.some((e) => e.from === "d" && e.to === "b"));
});

test("buildNeighborhood：direction=deps 只看依赖侧", () => {
  const g = buildNeighborhood(index(), "a", 1, "deps");
  assert.ok(g);
  assert.deepEqual(
    g.nodes.map((n) => n.name).sort(),
    ["a", "b", "c"],
  );
  assert.equal(g.nodes.find((n) => n.name === "b")?.side, "dep");
  assert.equal(g.nodes.find((n) => n.name === "c")?.side, "dep");
  assert.deepEqual(
    g.edges
      .map((e) => `${e.from}->${e.to}`)
      .sort(),
    ["a->b", "a->c", "b->c"],
  );
});

test("buildNeighborhood：direction=rdeps 且无人依赖时只剩根", () => {
  const g = buildNeighborhood(index(), "a", 1, "rdeps");
  assert.ok(g);
  assert.deepEqual(
    g.nodes.map((n) => n.name),
    ["a"],
  );
  assert.deepEqual(g.edges, []);
});

test("buildNeighborhood：超过节点上限则截断", () => {
  const g = buildNeighborhood(index(), "c", 2, "both", 2);
  assert.ok(g);
  assert.equal(g.nodes.length, 2); // 中心 + 子图内度数最高的一个
  assert.equal(g.truncated, true);
  assert.ok(g.nodes.some((n) => n.name === "c")); // 中心必留
});

// ---------------------------------------------------------------------------
// buildSubgraph：视图的可调旋钮（这就是"所有依赖 glibc 的包、不含 glibc"的实现）
// ---------------------------------------------------------------------------

test("buildSubgraph：excludeRoot 给出不含中心的诱导子图，viewDegree 只数子图内的边", () => {
  const g = buildSubgraph(index(), { root: "c", direction: "rdeps", excludeRoot: true });
  assert.ok(g);
  assert.equal(g.excludeRoot, true);
  assert.deepEqual(
    g.nodes.map((n) => n.name).sort(),
    ["a", "b"],
  ); // c 自己不在节点集里
  // 子图内只剩 a→b 一条边（a→c、b→c 因 c 被排除而丢弃）
  assert.deepEqual(g.edges, [{ from: "a", to: "b" }]);
  const byName = new Map(g.nodes.map((n) => [n.name, n]));
  assert.equal(byName.get("a")?.viewDegree, 1);
  assert.equal(byName.get("b")?.viewDegree, 1);
  assert.equal(byName.get("a")?.side, "rdep"); // 侧别相对被排除的中心仍然成立
});

test("buildSubgraph：minDegree 降噪，中心不受限", () => {
  // 全图（不含 c）：a→b 一条边 → a、b 的 viewDegree 都是 1
  const all = buildSubgraph(index(), { root: "c", direction: "rdeps", excludeRoot: true });
  assert.equal(all?.filtered, 0);
  // 要求度 ≥ 2：a、b 都被筛掉
  const strict = buildSubgraph(index(), {
    root: "c",
    direction: "rdeps",
    excludeRoot: true,
    minDegree: 2,
  });
  assert.ok(strict);
  assert.equal(strict.nodes.length, 0);
  assert.equal(strict.filtered, 2);
  // 不排除中心时，中心豁免：度 ≥ 5 也留得住它
  const keepRoot = buildSubgraph(index(), { root: "c", direction: "both", minDegree: 5 });
  assert.deepEqual(
    keepRoot?.nodes.map((n) => n.name),
    ["c"],
  );
});

test("buildSubgraph：limit 按子图内度数取前 N 个", () => {
  const g = buildSubgraph(index(), { root: "c", depth: 2, direction: "both", limit: 3 });
  assert.ok(g);
  assert.equal(g.nodes.length, 3);
  assert.equal(g.truncated, true);
  assert.ok(g.nodes.some((n) => n.name === "c")); // 中心必留
  // 另外两个应是度数最高的（a、b 各 2，d 只有 1）
  assert.ok(g.nodes.some((n) => n.name === "a"));
  assert.ok(g.nodes.some((n) => n.name === "b"));
  assert.ok(!g.nodes.some((n) => n.name === "d"));
});

test("buildSubgraph：glibc 场景 —— 直接依赖者、不含中心、可按度降噪", () => {
  // 用一个迷你"glibc"验证语义：hub ← x ← y（x、y 都直接依赖 hub）
  const blocks = parseInfoBlocks(
    [
      "Name            : hub",
      "Version         : 1",
      "Depends On      : None",
      "Provides        : None",
      "",
      "Name            : x",
      "Version         : 1",
      "Depends On      : hub",
      "Provides        : None",
      "",
      "Name            : y",
      "Version         : 1",
      "Depends On      : hub  x",
      "Provides        : None",
      "",
    ].join("\n"),
  );
  const idx = buildIndex(blocks);
  const g = buildSubgraph(idx, { root: "hub", direction: "rdeps", excludeRoot: true });
  assert.ok(g);
  assert.deepEqual(
    g.nodes.map((n) => n.name),
    ["x", "y"],
  ); // hub 被排除
  assert.deepEqual(g.edges, [{ from: "y", to: "x" }]); // 只剩它们之间的联系
  const byName = new Map(g.nodes.map((n) => [n.name, n]));
  assert.equal(byName.get("x")?.viewDegree, 1);
  assert.equal(byName.get("y")?.viewDegree, 1);
  assert.equal(byName.get("x")?.rdeps, 1); // 全局入度仍是 1（y 依赖它）
});

// ---------------------------------------------------------------------------
// 全系统概览
// ---------------------------------------------------------------------------

test("graphOverview：统计、枢纽排行与骨架图", () => {
  const o = graphOverview(index(), 3);
  assert.equal(o.total, 4);
  assert.equal(o.edges, 4); // a→b a→c b→c d→b
  assert.equal(o.unresolved, 1);
  assert.equal(o.noRdeps, 2); // a、d 无人依赖
  assert.deepEqual(
    o.topRdeps.map((t) => t.name),
    ["b", "c", "a"], // 入度降序，同度按名称
  );
  assert.equal(o.topRdeps[0]?.rdeps, 2);
  assert.equal(o.backbone.nodes.length, 3);
  assert.deepEqual(
    o.backbone.edges
      .map((e) => `${e.from}->${e.to}`)
      .sort(),
    ["a->b", "a->c", "b->c"],
  );
});

// ---------------------------------------------------------------------------
// 路由：路径模板互不遮蔽；缺 name 时不触发 pacman（提前 400）
// ---------------------------------------------------------------------------

test("路由模板：/api/packages/graph 与 /overview、info/:name 互不遮蔽", () => {
  assert.ok(matchPath("/api/packages/graph", "/api/packages/graph"));
  assert.ok(matchPath("/api/packages/graph/overview", "/api/packages/graph/overview"));
  assert.equal(matchPath("/api/packages/info/:name", "/api/packages/graph/overview"), null);
  assert.equal(matchPath("/api/packages/graph/overview", "/api/packages/info/foo"), null);
  // info 仍能取到参数
  assert.deepEqual(matchPath("/api/packages/info/:name", "/api/packages/info/bash"), {
    name: "bash",
  });
});

test("GET /api/packages/graph：缺少 name 时直接 400（不查系统）", async () => {
  const route = packageRoutes.find((r) => r.path === "/api/packages/graph");
  assert.ok(route);
  const url = new URL("http://localhost/api/packages/graph");
  const result = await route.handler({ url, params: {} } as never);
  assert.equal(result.status, 400);
});
