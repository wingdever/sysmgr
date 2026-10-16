import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { run } from "../../core/exec.ts";
import { loadLaunchers } from "../apps/desktop.ts";
import { installRoot, resolveOwners } from "../apps/model.ts";
import type { AppLauncher } from "../apps/types.ts";
import * as portsModel from "../ports/model.ts";
import type { PortEntry } from "../ports/types.ts";
import { listProjects } from "../projects/store.ts";
import {
  activeRoots,
  appImageVersion,
  classify,
  detectDirVersion,
  readLink,
  scan,
  sniffDir,
  type ProjectRef,
  type ScanResult,
  type ScannedEntry,
  type VersionInfo,
} from "./scan.ts";
import { recordMap } from "./store.ts";
import type {
  ContentSniff,
  EntryPoint,
  InventoryResult,
  InventoryStats,
  ItemDetail,
  UnmanagedItem,
  UnmanagedRecord,
} from "./types.ts";

// ---------------------------------------------------------------------------
// 取证 + 组装。依赖方向：unmanaged → apps（复用纯函数与 .desktop 枚举）、
// unmanaged → ports、unmanaged → projects。与现有的 desktops → apps 同向，不成环。
//
// 只有 buildInventory / entryPointsFor / matchRunningPaths 是纯函数（可单测）；
// 其余做实时取证（文件系统 / pacman / ss / du）。
// 详见 docs/unmanaged.md。
// ---------------------------------------------------------------------------

export interface CandidateFacts {
  content: ContentSniff | null;
  version: VersionInfo | null;
}

// ---------------------------------------------------------------------------
// 纯函数：入口
// ---------------------------------------------------------------------------

/** `inner` 是否等于 `outer` 或位于其下（路径包含判断，唯一的实现处）。 */
function inside(inner: string | null, outer: string): boolean {
  if (!inner) return false;
  return inner === outer || inner.startsWith(`${outer}/`);
}

/**
 * 一个软件的"入口"：PATH 里的符号链接（如 `~/Software/bin/code`）与
 * 关联的 `.desktop` 启动项。**全部实时推导**——这恰好是"这个目录里的东西真能跑吗"
 * 的答案，也是与 apps 模块的衔接点（apps 用 `installRoot(exec)` 得到同一个目录）。
 */
export function entryPointsFor(
  path: string,
  links: readonly { link: string; target: string }[],
  launchers: readonly AppLauncher[],
): EntryPoint[] {
  const out: EntryPoint[] = [];
  for (const link of links) {
    if (inside(link.target, path)) {
      out.push({ path: link.link, kind: "bin", target: link.target, label: null });
    }
  }
  for (const launcher of launchers) {
    if (inside(launcher.exec, path)) {
      out.push({ path: launcher.path, kind: "desktop", target: launcher.exec, label: launcher.name });
    }
  }
  return out;
}

/** 一条进程信号：`exe` 来自 `/proc/<pid>/exe`，`cwd` 来自 `/proc/<pid>/cwd`。 */
export interface ProcSignal {
  exe?: string;
  cwd?: string;
}

/**
 * 哪些候选**正在运行**。
 *
 * 只看 `exe` 是不够的：解释型软件（node / python / java）的 `exe` 是**解释器**，
 * 例如 sysmgr 自己的进程 `exe=/usr/bin/node`，但 `cwd=/home/wing/Projects/sysmgr` ——
 * 只按 exe 判会漏掉这类软件。所以 cwd 也要看。
 *
 * cwd 之所以敢用：输入集合本来就只是**持有监听端口的进程**，
 * 不是"所有进程"，所以不会因为"某个终端恰好停在那个目录"而误报。
 */
export function matchRunningPaths(
  candidates: readonly ScannedEntry[],
  procs: readonly ProcSignal[],
): Set<string> {
  const running = new Set<string>();
  for (const proc of procs) {
    for (const candidate of candidates) {
      if (candidate.form === "dir") {
        if (proc.exe && (installRoot(proc.exe) === candidate.path || inside(proc.exe, candidate.path))) {
          running.add(candidate.path);
        } else if (proc.cwd && inside(proc.cwd, candidate.path)) {
          running.add(candidate.path);
        }
      } else if (candidate.form === "file") {
        if (proc.exe === candidate.path) running.add(candidate.path);
      } else if (candidate.linkTarget && candidate.linkTarget === proc.exe) {
        running.add(candidate.path);
      }
    }
  }
  return running;
}

/** 某候选的进程正在监听的端口（详情页用）。 */
export function portsFor(
  path: string,
  form: string,
  linkTarget: string | null,
  entries: readonly PortEntry[],
): Array<{ port: number; protocol: string; scope: string | null }> {
  const out: Array<{ port: number; protocol: string; scope: string | null }> = [];
  for (const entry of entries) {
    const hit = entry.processes.some((proc) => {
      if (form === "exec") return Boolean(proc.exe && proc.exe === linkTarget);
      if (form === "file") return proc.exe === path;
      if (proc.exe && (installRoot(proc.exe) === path || inside(proc.exe, path))) return true;
      return Boolean(proc.cwd && inside(proc.cwd, path));
    });
    if (hit) out.push({ port: entry.port, protocol: entry.protocol, scope: entry.scope });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 纯函数：组装清单
// ---------------------------------------------------------------------------

export interface BuildInventoryInput {
  scan: ScanResult;
  owners: ReadonlyMap<string, string>;
  projects: readonly ProjectRef[];
  records: ReadonlyMap<string, UnmanagedRecord>;
  facts: ReadonlyMap<string, CandidateFacts>;
  entryPoints: ReadonlyMap<string, EntryPoint[]>;
  running: ReadonlySet<string>;
}

/** 排序权重：先"真·未托管"，再按类型名，最后按名称。 */
const KIND_ORDER: Record<string, number> = {
  unmanaged: 0,
  toolchain: 1,
  venv: 2,
  linkfarm: 3,
  project: 4,
  pacman: 5,
};

export function buildInventory(input: BuildInventoryInput): {
  items: UnmanagedItem[];
  stats: InventoryStats;
} {
  const { scan: scanned, owners, projects, records, facts, entryPoints, running } = input;
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));

  const items: UnmanagedItem[] = scanned.entries.map((entry) => {
    const content = facts.get(entry.path)?.content ?? null;
    const classification = classify({ entry, owners, projects, content });
    const record = records.get(entry.path) ?? null;

    const own: EntryPoint[] =
      entry.form === "exec"
        ? [{ path: entry.path, kind: "bin", target: entry.linkTarget, label: null }]
        : [];
    const points = [...own, ...(entryPoints.get(entry.path) ?? [])];

    return {
      path: entry.path,
      name: entry.name,
      source: entry.source,
      form: entry.form,
      kind: classification.kind,
      reason: classification.reason,
      owner: classification.owner,
      version: facts.get(entry.path)?.version?.version ?? null,
      versionSource: facts.get(entry.path)?.version?.source ?? null,
      content,
      entrypoints: points,
      running: running.has(entry.path),
      verdict: record?.verdict ?? null,
      note: record?.note ?? "",
      projectId: record?.projectId ?? null,
      projectName: record?.projectId != null ? (projectNames.get(record.projectId) ?? null) : null,
      recorded: record !== null,
    };
  });

  items.sort((a, b) => {
    const ka = KIND_ORDER[a.kind] ?? 9;
    const kb = KIND_ORDER[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true });
  });

  const unmanagedItems = items.filter((item) => item.kind === "unmanaged");
  const stats: InventoryStats = {
    total: items.length,
    unmanaged: unmanagedItems.length,
    pending: unmanagedItems.filter((item) => !item.recorded).length,
    keep: items.filter((item) => item.verdict === "keep").length,
    cleanup: items.filter((item) => item.verdict === "cleanup").length,
    excluded: items.length - unmanagedItems.length,
  };
  return { items, stats };
}

// ---------------------------------------------------------------------------
// 取证（实时）
// ---------------------------------------------------------------------------

/** 收集"入口目录"里的符号链接：link → 解析目标（绝对）。 */
export function listLinks(dirs: readonly string[]): Array<{ link: string; target: string }> {
  const out: Array<{ link: string; target: string }> = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      if (!dirent.isSymbolicLink()) continue;
      const link = join(dir, dirent.name);
      if (seen.has(link)) continue;
      seen.add(link);
      const target = readLink(link);
      if (target) out.push({ link, target });
    }
  }
  return out;
}

/** 目录占用（`du`）；文件直接取 stat.size。**按需调用**——扫描时不碰它。 */
export async function pathSize(path: string, form: string): Promise<number | null> {
  if (form !== "dir") {
    try {
      return statSync(path).size;
    } catch {
      return null;
    }
  }
  const result = await run("du", ["-s", "--block-size=1", path], { timeoutMs: 30_000 });
  if (!result.ok) return null;
  const first = result.stdout.trim().split("\n")[0] ?? "";
  const size = Number(first.split(/\s+/)[0]);
  return Number.isFinite(size) ? size : null;
}

function factsFor(entries: readonly ScannedEntry[]): Map<string, CandidateFacts> {
  const facts = new Map<string, CandidateFacts>();
  for (const entry of entries) {
    if (entry.form === "dir") {
      facts.set(entry.path, { content: sniffDir(entry.path), version: detectDirVersion(entry.path) });
    } else if (entry.form === "file") {
      const version = appImageVersion(entry.name);
      facts.set(entry.path, {
        content: null,
        version: version ? { version, source: "文件名" } : null,
      });
    } else {
      facts.set(entry.path, { content: null, version: null });
    }
  }
  return facts;
}

function projectRefs(db: DatabaseSync): ProjectRef[] {
  const out: ProjectRef[] = [];
  for (const project of listProjects(db)) {
    if (project.path) out.push({ id: project.id, name: project.name, path: project.path });
  }
  return out;
}

/** 组装完整的候选清单（实时取证：白名单扫描 + pacman + ss + .desktop + 库里的结论）。 */
export async function inventory(db: DatabaseSync): Promise<InventoryResult> {
  const home = homedir();
  const scanned = scan(activeRoots(home));
  const projects = projectRefs(db);
  const records = recordMap(db);
  const facts = factsFor(scanned.entries);

  const owners = await resolveOwners(scanned.entries.map((entry) => entry.path));
  const launchers = loadLaunchers();

  // 入口目录：bin 类根 + 内容几乎全是符号链接的候选目录（如 ~/Software/bin）
  const linkDirs = new Set<string>();
  for (const root of scanned.roots) {
    if (root.exists && root.kind === "bin") linkDirs.add(root.path);
  }
  for (const entry of scanned.entries) {
    if (entry.form === "dir" && facts.get(entry.path)?.content?.allSymlinks) linkDirs.add(entry.path);
  }
  const links = listLinks([...linkDirs]);

  const entryPoints = new Map<string, EntryPoint[]>();
  for (const entry of scanned.entries) {
    entryPoints.set(entry.path, entryPointsFor(entry.path, links, launchers));
  }

  const listening = await portsModel.listListening();
  const procs = listening.entries.flatMap((entry) =>
    entry.processes.map((proc) => ({ exe: proc.exe, cwd: proc.cwd })),
  );
  const running = matchRunningPaths(scanned.entries, procs);

  const { items, stats } = buildInventory({
    scan: scanned,
    owners,
    projects,
    records,
    facts,
    entryPoints,
    running,
  });

  return { home, roots: scanned.roots, stats, items, warnings: scanned.warnings };
}

/** 单项详情：比列表多出大小（**按需**）、监听端口、同名项目提醒。 */
export async function itemDetail(
  db: DatabaseSync,
  path: string,
  options: { withSize?: boolean } = {},
): Promise<ItemDetail | null> {
  const result = await inventory(db);
  const item = result.items.find((candidate) => candidate.path === path);
  if (!item) return null;

  const listening = await portsModel.listListening();
  const binTarget = item.entrypoints.find((point) => point.path === item.path)?.target ?? null;
  const ports = portsFor(item.path, item.form, binTarget, listening.entries);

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
    // 大小默认**不算**：`du` 在 ~/flutter-sdk 这类目录上要几秒，
    // 让调用方显式要求（?size=1），界面再给一个「计算大小」按钮。
    sizeBytes: options.withSize ? await pathSize(item.path, item.form) : null,
    ports,
    nameClashProjects,
  };
}
