import { config } from "../../core/config.ts";
import { run } from "../../core/exec.ts";
import { loadAptIndex } from "./apt.ts";
import { detectPackageBackend } from "./backend.ts";
import { parseKeyValues } from "./pacman.ts";

// ---------------------------------------------------------------------------
// 包依赖图（有向图：A → B 表示「A 依赖 B」）。
//
// 证据：`pacman -Qi`（**无参数 = 全部已安装**）一次给出每个包的
// Depends On / Provides / Version。实测 1366 个包 ~0.19s，故实时计算、**不落库**。
//
// 依赖 token 不全是包名，必须两轮归位：
//   1. 版本约束：`binutils>=2.28` / `alsa-lib=1.2.16.1` → 去掉约束即包名；
//   2. 虚拟提供 / soname：`awk`、`libreadline.so=8-64` → 用 `Provides` 映射回真实包
//      （Arch 的 `Provides` 里就带着 soname，所以能解析）。
// 两轮都归位不了的 token 计入 `unresolved`（如实上报，绝不伪造节点）。
//
// **有环**：这不是 DAG（Arch 存在循环依赖），所以布局/遍历按 BFS 深度 + visited 去重。
//
// 只有 buildIndex / buildNeighborhood / graphOverview 是纯函数（可单测）；
// loadIndex 做实时取证（pacman）。
// ---------------------------------------------------------------------------

export type GraphDirection = "both" | "deps" | "rdeps";

/** 一个包的依赖索引。 */
export interface DepIndex {
  /** name → 版本。 */
  version: Map<string, string>;
  /** name → 它依赖的真实包名（去重、无自环、已排序）。 */
  deps: Map<string, string[]>;
  /** name → 依赖它的真实包名（反向索引，已排序）。 */
  rdeps: Map<string, string[]>;
  /** 无法归位的依赖 token 出现次数。 */
  unresolved: number;
}

/** 图上的一个节点（全系统 / 邻域通用）。 */
export interface GraphNode {
  name: string;
  version: string;
  /** 出边数：它依赖了多少包。 */
  deps: number;
  /** 入边数：多少包依赖它。 */
  rdeps: number;
}

export interface GraphEdge {
  /** 依赖方。 */
  from: string;
  /** 被依赖方。 */
  to: string;
}

/** 图上的节点：除全局度数外，带「在本子图内」的度数与所处的一侧。 */
export interface NeighborhoodNode extends GraphNode {
  /** 距根的跳数（根为 0）。 */
  depth: number;
  /** 根 / 依赖侧（它需要的）/ 被依赖侧（谁需要它）。 */
  side: "root" | "dep" | "rdep";
  /**
   * **本子图内**的度数（子图内的出边 + 入边）。
   * 与全局 `deps`/`rdeps` 不同：排除中心后，指向中心的边不计入，
   * 于是 154 个"只靠 glibc 相连"的包在此为 0 —— 这正是降噪筛选用它做依据的原因。
   */
  viewDegree: number;
}

/** 子图查询参数（视图的可调旋钮，全部可选、有默认值）。 */
export interface GraphQuery {
  /** 遍历起点（中心）。 */
  root: string;
  /** 展开层数，1..3。 */
  depth?: number;
  /** 展开方向。 */
  direction?: GraphDirection;
  /** 是否把中心也排除出节点集（= 看"它们自己之间"的诱导子图）。 */
  excludeRoot?: boolean;
  /** 只保留"本子图内度数 ≥ N"的节点（降噪）；中心不受此限。 */
  minDegree?: number;
  /** 返回节点数上限（按子图内度数降序取）。 */
  limit?: number;
}

export interface Neighborhood {
  root: string;
  depth: number;
  direction: GraphDirection;
  excludeRoot: boolean;
  minDegree: number;
  nodes: NeighborhoodNode[];
  edges: GraphEdge[];
  /** 是否因节点数上限被截断。 */
  truncated: boolean;
  /** 因 `minDegree` 被筛掉的节点数。 */
  filtered: number;
  /** 索引里无法归位的依赖 token 数（全局，透明起见带上）。 */
  unresolved: number;
}

export interface GraphOverview {
  /** 已安装包总数。 */
  total: number;
  /** 依赖边总数。 */
  edges: number;
  unresolved: number;
  /** 没有任何包依赖它的包数（顶层应用 / 叶子）。 */
  noRdeps: number;
  /** 被依赖最多的包。 */
  topRdeps: Array<{ name: string; version: string; rdeps: number }>;
  /** 全系统"骨架"：被依赖最多的 N 个包及其相互依赖。 */
  backbone: { limit: number; nodes: GraphNode[]; edges: GraphEdge[] };
}

// ---------------------------------------------------------------------------
// 纯函数：解析与建图
// ---------------------------------------------------------------------------

/** 取依赖 token 的**基名**：`binutils>=2.28` / `libreadline.so=8-64` → 基名。 */
export function depBaseName(token: string): string {
  return (token.trim().split(/[<>=]/, 1)[0] ?? "").trim();
}

function splitTokens(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s && s !== "None");
}

/** 拆分 `pacman -Qi` 的多个信息块（以空行分隔）。 */
export function parseInfoBlocks(stdout: string): Array<Record<string, string>> {
  const blocks: Array<Record<string, string>> = [];
  for (const chunk of stdout.split(/\n[ \t]*\n/)) {
    if (!chunk.trim()) continue;
    const kv = parseKeyValues(chunk);
    if (kv["Name"]) blocks.push(kv);
  }
  return blocks;
}

/** 由 `pacman -Qi` 的信息块建立依赖索引（纯函数）。 */
export function buildIndex(blocks: readonly Record<string, string>[]): DepIndex {
  const version = new Map<string, string>();
  const rawDeps = new Map<string, string[]>();
  const provides = new Map<string, string>();

  for (const kv of blocks) {
    const name = kv["Name"];
    if (!name) continue;
    version.set(name, kv["Version"] ?? "");
    rawDeps.set(name, splitTokens(kv["Depends On"]));
    for (const token of splitTokens(kv["Provides"])) {
      const base = depBaseName(token);
      if (!base || base === name) continue;
      // 多个提供者时取字典序最小者，保证确定性
      const existing = provides.get(base);
      if (existing === undefined || name < existing) provides.set(base, name);
    }
  }

  const deps = new Map<string, string[]>();
  const rdeps = new Map<string, string[]>();
  for (const name of version.keys()) rdeps.set(name, []);

  let unresolved = 0;
  for (const [name, raw] of rawDeps) {
    const targets = new Set<string>();
    for (const token of raw) {
      const base = depBaseName(token);
      const target = version.has(base) ? base : provides.get(base);
      if (!target) {
        unresolved += 1;
        continue;
      }
      if (target === name) continue; // 自环（自己的 soname 提供）丢弃
      targets.add(target);
    }
    const list = [...targets].sort();
    deps.set(name, list);
    for (const target of list) rdeps.get(target)?.push(name);
  }
  for (const list of rdeps.values()) list.sort();

  return { version, deps, rdeps, unresolved };
}

/** 节点数默认上限 / 硬上限。 */
export const NEIGHBORHOOD_LIMIT = 300;
export const NEIGHBORHOOD_LIMIT_MAX = 1500;
/** 遍历期的安全上限：先按 BFS 收完候选，再按子图内度数取前 limit 个。 */
const TRAVERSAL_CAP = 4000;

/**
 * 以 `root` 为中心、按查询参数取一个**子图**（纯函数）。
 *
 * 流程：BFS 收候选 →（可选）排除中心 →（可选）按子图内度数降噪 → 按度数取前 `limit` 个。
 * `root` 未安装返回 null。
 *
 * 这样一套参数即可覆盖多种视角，例如「所有依赖 glibc 的包，且不含 glibc」＝
 * `{ root: "glibc", direction: "rdeps", depth: 1, excludeRoot: true }`。
 */
export function buildSubgraph(index: DepIndex, query: GraphQuery): Neighborhood | null {
  const { root } = query;
  if (!index.version.has(root)) return null;
  const depth = query.depth ?? 1;
  const direction = query.direction ?? "both";
  const excludeRoot = query.excludeRoot ?? false;
  const minDegree = Math.max(0, query.minDegree ?? 0);
  const limit = Math.min(NEIGHBORHOOD_LIMIT_MAX, Math.max(1, query.limit ?? NEIGHBORHOOD_LIMIT));

  const wantDeps = direction === "both" || direction === "deps";
  const wantRdeps = direction === "both" || direction === "rdeps";

  // --- 1. BFS 收候选 -------------------------------------------------------
  const sideOf = new Map<string, "dep" | "rdep">();
  const depthOf = new Map<string, number>([[root, 0]]);
  const queue: Array<{ name: string; side: "dep" | "rdep"; d: number }> = [];

  if (wantDeps) for (const t of index.deps.get(root) ?? []) queue.push({ name: t, side: "dep", d: 1 });
  if (wantRdeps) for (const t of index.rdeps.get(root) ?? []) queue.push({ name: t, side: "rdep", d: 1 });

  let truncated = false;
  let head = 0;
  while (head < queue.length) {
    const item = queue[head++] as { name: string; side: "dep" | "rdep"; d: number };
    if (depthOf.has(item.name)) continue; // BFS：首次到达即最小深度
    if (depthOf.size >= TRAVERSAL_CAP) {
      truncated = true;
      continue;
    }
    depthOf.set(item.name, item.d);
    sideOf.set(item.name, item.side);
    if (item.d >= depth) continue;
    const next = item.side === "dep" ? index.deps.get(item.name) : index.rdeps.get(item.name);
    for (const t of next ?? []) queue.push({ name: t, side: item.side, d: item.d + 1 });
  }

  // --- 2. 初始节点集（可选排除中心） --------------------------------------
  const all = [...depthOf.keys()];
  const initial = excludeRoot ? all.filter((name) => name !== root) : all;

  // --- 3. 子图内度数（只数两端都在集合内的边） ----------------------------
  const degree = new Map<string, number>();
  for (const name of initial) degree.set(name, 0);
  const collectEdges = (set: ReadonlySet<string>): GraphEdge[] => {
    const out: GraphEdge[] = [];
    for (const name of set) {
      for (const target of index.deps.get(name) ?? []) {
        if (set.has(target)) out.push({ from: name, to: target });
      }
    }
    return out;
  };
  for (const edge of collectEdges(new Set(initial))) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }

  // --- 4. 降噪（中心不受限） ----------------------------------------------
  let kept = minDegree > 0 ? initial.filter((n) => n === root || (degree.get(n) ?? 0) >= minDegree) : initial;
  const filtered = initial.length - kept.length;

  // --- 5. 按子图内度数取前 limit 个（中心必留） ---------------------------
  if (kept.length > limit) {
    const sortedByDegree = kept
      .slice()
      .sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b));
    const pinned = kept.includes(root) ? [root] : [];
    kept = [...new Set([...pinned, ...sortedByDegree])].slice(0, limit);
    truncated = true;
  }

  const finalSet = new Set(kept);
  const edges = collectEdges(finalSet);
  const nodes: NeighborhoodNode[] = kept.map((name) => ({
    name,
    version: index.version.get(name) ?? "",
    deps: index.deps.get(name)?.length ?? 0,
    rdeps: index.rdeps.get(name)?.length ?? 0,
    depth: depthOf.get(name) ?? 0,
    side: name === root ? "root" : (sideOf.get(name) ?? "dep"),
    viewDegree: degree.get(name) ?? 0,
  }));
  const rank = { dep: 0, root: 1, rdep: 2 } as const;
  nodes.sort(
    (a, b) =>
      rank[a.side] - rank[b.side] ||
      a.depth - b.depth ||
      b.viewDegree - a.viewDegree ||
      b.rdeps - a.rdeps ||
      a.name.localeCompare(b.name),
  );

  return {
    root,
    depth,
    direction,
    excludeRoot,
    minDegree,
    nodes,
    edges,
    truncated,
    filtered,
    unresolved: index.unresolved,
  };
}

/** `buildSubgraph` 的便捷封装：不留中心、不降噪。 */
export function buildNeighborhood(
  index: DepIndex,
  root: string,
  depth: number,
  direction: GraphDirection,
  limit: number = NEIGHBORHOOD_LIMIT,
): Neighborhood | null {
  return buildSubgraph(index, { root, depth, direction, limit });
}

/** 全系统概览（纯函数）：统计 + 枢纽排行 + 骨架图。 */
export function graphOverview(index: DepIndex, limit = 60): GraphOverview {
  const byRdeps = (name: string) => index.rdeps.get(name)?.length ?? 0;
  const names = [...index.version.keys()];

  let edges = 0;
  for (const list of index.deps.values()) edges += list.length;

  const ranked = names
    .slice()
    .sort((a, b) => byRdeps(b) - byRdeps(a) || a.localeCompare(b))
    .slice(0, limit);

  const topRdeps = ranked.map((name) => ({
    name,
    version: index.version.get(name) ?? "",
    rdeps: byRdeps(name),
  }));

  const backboneSet = new Set(ranked);
  const backboneEdges: GraphEdge[] = [];
  for (const name of ranked) {
    for (const target of index.deps.get(name) ?? []) {
      if (backboneSet.has(target)) backboneEdges.push({ from: name, to: target });
    }
  }

  return {
    total: names.length,
    edges,
    unresolved: index.unresolved,
    noRdeps: names.filter((name) => byRdeps(name) === 0).length,
    topRdeps,
    backbone: {
      limit,
      nodes: ranked.map((name) => ({
        name,
        version: index.version.get(name) ?? "",
        deps: index.deps.get(name)?.length ?? 0,
        rdeps: byRdeps(name),
      })),
      edges: backboneEdges,
    },
  };
}

// ---------------------------------------------------------------------------
// 实时取证
// ---------------------------------------------------------------------------

/**
 * 读取全部已安装包的依赖索引（实时取证，不落库）。
 * - pacman 后端：`pacman -Qi` 无参数 = 全部已安装（实测 ~0.19s）；
 * - apt 后端：`dpkg-query -W` 一次取全量 Depends / Provides。
 */
export async function loadIndex(): Promise<DepIndex> {
  if (detectPackageBackend() === "apt") return loadAptIndex();
  const result = await run(config.pacman, ["-Qi"], { timeoutMs: 30_000 });
  return buildIndex(parseInfoBlocks(result.stdout));
}
