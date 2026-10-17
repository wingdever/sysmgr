import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { run } from "../../core/exec.ts";
import * as portsModel from "../ports/model.ts";
import type { PortEntry, PortProcess } from "../ports/types.ts";
import { listProjects } from "../projects/store.ts";
import {
  activeRoots,
  inspectService,
  scanServices,
  type ScannedService,
  type ScanResult,
  type ServiceFacts,
} from "./scan.ts";
import { recordMap } from "./store.ts";
import type {
  InventoryResult,
  InventoryStats,
  ItemDetail,
  ServiceRecord,
  ServiceState,
  UnmanagedService,
} from "./types.ts";

// ---------------------------------------------------------------------------
// 取证 + 组装。依赖方向：unmanaged-services → ports（取监听进程）、
// unmanaged-services → projects（读项目做同名提醒 / 归属下拉）。
// 比 unmanaged → apps → ports 更浅，仍是单向、无环。
//
// 只有 buildInventory / matchRunning / portsFor 是纯函数（可单测）；
// 其余做实时取证（文件系统 / ss / du）。
// 详见 docs/unmanaged-services.md。
// ---------------------------------------------------------------------------

/** `inner` 是否等于 `outer` 或位于其下（路径包含判断）。 */
function inside(inner: string | null | undefined, outer: string): boolean {
  if (!inner) return false;
  return inner === outer || inner.startsWith(`${outer}/`);
}

// ---------------------------------------------------------------------------
// 纯函数：运行态
// ---------------------------------------------------------------------------

/** 一条进程信号：`exe` 来自 `/proc/<pid>/exe`，`cwd` 来自 `/proc/<pid>/cwd`。 */
export interface ProcSignal {
  exe?: string;
  cwd?: string;
}

/**
 * 哪些服务**正在运行**。
 *
 * 只看 `exe` 不够：解释型服务的 `exe` 是**解释器**——`~/Service/funasr/.venv/bin/python`
 * 虽然路径就在目录里，但 `~/Service/fwnv` 这类直接跑 `python test.py` 的服务，
 * 进程 cwd 才落在服务目录内。所以 `exe` 与 `cwd` 都要看。
 *
 * cwd 之所以敢用：输入集合本来只是**持有监听端口的进程**，不是"所有进程"，
 * 不会因为某个终端恰好停在那个目录而误报。
 */
export function matchRunning(
  candidates: readonly { path: string }[],
  procs: readonly ProcSignal[],
): Set<string> {
  const running = new Set<string>();
  for (const proc of procs) {
    for (const candidate of candidates) {
      if (inside(proc.exe, candidate.path) || inside(proc.cwd, candidate.path)) {
        running.add(candidate.path);
      }
    }
  }
  return running;
}

/** 某服务的进程正在监听的端口（按 `exe` 与 `cwd` 匹配）。 */
export function portsFor(
  path: string,
  entries: readonly PortEntry[],
): Array<{ port: number; protocol: string; scope: string | null }> {
  const out: Array<{ port: number; protocol: string; scope: string | null }> = [];
  for (const entry of entries) {
    const hit = entry.processes.some((proc: PortProcess) => {
      return inside(proc.exe, path) || inside(proc.cwd, path);
    });
    if (hit) out.push({ port: entry.port, protocol: entry.protocol, scope: entry.scope });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 纯函数：归类 + 组装清单
// ---------------------------------------------------------------------------

/**
 * 生命迹象判定。**证据即结论**（这套证据本身就是"它是不是一个服务"的答案）：
 * 运行中 > 探测到入口 > 什么也没有。
 */
export function classifyState(
  running: boolean,
  entrypointCount: number,
): { state: ServiceState; reason: string } {
  if (running) {
    return { state: "running", reason: "有进程在运行（进程的 exe / cwd 落在本目录内）" };
  }
  if (entrypointCount > 0) {
    return {
      state: "stopped",
      reason: `未在运行，但探测到 ${entrypointCount} 个可能的启动入口 —— 需要时可手动启动`,
    };
  }
  return {
    state: "unknown",
    reason: "没在运行、也没探测到启动入口 —— 需要你亲眼看看（可手填启动方式）",
  };
}

export interface ProjectRef {
  id: number;
  name: string;
  path: string;
}

export interface BuildInventoryInput {
  scan: ScanResult;
  records: ReadonlyMap<string, ServiceRecord>;
  facts: ReadonlyMap<string, ServiceFacts>;
  running: ReadonlySet<string>;
  ports: ReadonlyMap<string, Array<{ port: number; protocol: string; scope: string | null }>>;
  projects: readonly ProjectRef[];
}

const EMPTY_FACTS: ServiceFacts = {
  entries: 0,
  sample: [],
  entrypoints: [],
  runtime: { hasVenv: false, venvs: [] },
  configs: [],
  manifests: [],
};

/** 排序权重：先运行中，再已停止，最后"没线索"；同类按名称。 */
const STATE_ORDER: Record<ServiceState, number> = { running: 0, stopped: 1, unknown: 2 };

export function buildInventory(input: BuildInventoryInput): {
  items: UnmanagedService[];
  stats: InventoryStats;
} {
  const { scan, records, facts, running, ports, projects } = input;
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));

  const items: UnmanagedService[] = scan.services.map((service: ScannedService) => {
    const observed = facts.get(service.path) ?? EMPTY_FACTS;
    const isRunning = running.has(service.path);
    const { state, reason } = classifyState(isRunning, observed.entrypoints.length);
    const record = records.get(service.path) ?? null;

    return {
      path: service.path,
      name: service.name,
      state,
      reason,
      running: isRunning,
      ports: ports.get(service.path) ?? [],
      entrypoints: observed.entrypoints,
      sample: observed.sample,
      entries: observed.entries,
      runtime: observed.runtime,
      configs: observed.configs,
      manifests: observed.manifests,
      note: record?.note ?? "",
      startHint: record?.startHint ?? "",
      projectId: record?.projectId ?? null,
      projectName: record?.projectId != null ? (projectNames.get(record.projectId) ?? null) : null,
      recorded: record !== null,
    };
  });

  items.sort((a, b) => {
    const sa = STATE_ORDER[a.state];
    const sb = STATE_ORDER[b.state];
    if (sa !== sb) return sa - sb;
    return a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true });
  });

  const stats: InventoryStats = {
    total: items.length,
    running: items.filter((item) => item.state === "running").length,
    stopped: items.filter((item) => item.state === "stopped").length,
    unknown: items.filter((item) => item.state === "unknown").length,
    pending: items.filter((item) => !item.recorded).length,
    recorded: items.filter((item) => item.recorded).length,
  };
  return { items, stats };
}

// ---------------------------------------------------------------------------
// 取证（实时）
// ---------------------------------------------------------------------------

/** 目录占用（`du`）。**按需调用**——扫描时不碰它。 */
export async function pathSize(path: string): Promise<number | null> {
  const result = await run("du", ["-s", "--block-size=1", path], { timeoutMs: 30_000 });
  if (!result.ok) return null;
  const first = result.stdout.trim().split("\n")[0] ?? "";
  const size = Number(first.split(/\s+/)[0]);
  return Number.isFinite(size) ? size : null;
}

function projectRefs(db: DatabaseSync): ProjectRef[] {
  const out: ProjectRef[] = [];
  for (const project of listProjects(db)) {
    if (project.path) out.push({ id: project.id, name: project.name, path: project.path });
  }
  return out;
}

/** 组装完整的服务清单（实时取证：目录扫描 + /proc + ss + 库里的用户知识）。 */
export async function inventory(db: DatabaseSync): Promise<InventoryResult> {
  const home = homedir();
  const scanned = scanServices(activeRoots(home));
  const warnings = [...scanned.warnings];

  const facts = new Map<string, ServiceFacts>();
  for (const service of scanned.services) {
    const observed = inspectService(service.path);
    if (observed) {
      facts.set(service.path, observed);
    } else {
      warnings.push(`无法读取 ${service.path}（权限？）`);
    }
  }

  const listening = await portsModel.listListening();
  const procs = listening.entries.flatMap((entry) =>
    entry.processes.map((proc) => ({ exe: proc.exe, cwd: proc.cwd })),
  );
  const running = matchRunning(scanned.services, procs);

  const ports = new Map<string, Array<{ port: number; protocol: string; scope: string | null }>>();
  for (const service of scanned.services) {
    ports.set(service.path, portsFor(service.path, listening.entries));
  }

  const { items, stats } = buildInventory({
    scan: scanned,
    records: recordMap(db),
    facts,
    running,
    ports,
    projects: projectRefs(db),
  });

  return { home, roots: scanned.roots, stats, items, warnings };
}

/** 单项详情：比列表多出大小（**按需**）与同名项目提醒。 */
export async function itemDetail(
  db: DatabaseSync,
  path: string,
  options: { withSize?: boolean } = {},
): Promise<ItemDetail | null> {
  const result = await inventory(db);
  const item = result.items.find((candidate) => candidate.path === path);
  if (!item) return null;

  const nameClashProjects = listProjects(db)
    .filter((project) => {
      if (project.id === item.projectId) return false;
      if (project.path === item.path) return false;
      const byName = project.name.toLowerCase() === item.name.toLowerCase();
      const byDir = project.path ? basename(project.path) === item.name : false;
      return byName || byDir;
    })
    .map((project) => ({ id: project.id, name: project.name, path: project.path }));

  return {
    item,
    // 大小默认**不算**：`du` 在几个 G 的服务目录上要几秒，让调用方显式要求（?size=1）。
    sizeBytes: options.withSize ? await pathSize(item.path) : null,
    nameClashProjects,
  };
}

/** 顺带导出一个小的健康检查（供测试与将来复用）：路径仍是目录吗。 */
export function isServiceDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
