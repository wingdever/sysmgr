import { basename, dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../../core/config.ts";
import { run } from "../../core/exec.ts";
import { listProjects } from "../projects/store.ts";
import type { Project } from "../projects/types.ts";
import * as portsModel from "../ports/model.ts";
import { buildRegistry } from "../ports/reconcile.ts";
import { matchProjectByCwd } from "../ports/suggest.ts";
import type { RegistryEntry } from "../ports/types.ts";
import { desktopDirs, loadLaunchers } from "./desktop.ts";
import { assignmentMap } from "./store.ts";
import type { AppEntry, AppLauncher, AppPort, AppStats, AppsResult } from "./types.ts";

// ---------------------------------------------------------------------------
// 聚合层：把"主体（包/目录/项目）× 界面面（desktop/端口）"join 成应用视图。
//
// 只有 buildApps 是纯函数（可单测）；其余做实时取证（文件系统 / pacman / ss）。
// 详见 docs/apps.md §6–7。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 包归属：`pacman -Qo <路径…>` 批量解析（实测 194 个 desktop ~70ms，故不缓存、不落库）
// ---------------------------------------------------------------------------

/** 解析 `pacman -Qo` 输出：`<路径> is owned by <包> <版本>`。 */
export function parsePacmanOwners(stdout: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /^(.+?) is owned by (\S+) \S+/;
  for (const line of stdout.split("\n")) {
    const match = re.exec(line.trim());
    if (!match || match[1] === undefined || match[2] === undefined) continue;
    // pacman 打印**目录**时会带尾斜杠（`/opt/google/ is owned by google-chrome …`），
    // 而调用方用的都是不带尾斜杠的路径——不归一化就会漏掉所有目录（unmanaged 模块的教训）。
    const path = match[1].replace(/\/+$/, "") || "/";
    if (!map.has(path)) map.set(path, match[2]);
  }
  return map;
}

const OWNER_BATCH = 256;

/** 批量查"这些路径分别属于哪个包"。无主的路径不在返回表中。 */
export async function resolveOwners(paths: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter(Boolean))];
  const owners = new Map<string, string>();
  for (let i = 0; i < unique.length; i += OWNER_BATCH) {
    const batch = unique.slice(i, i + OWNER_BATCH);
    const result = await run(config.pacman, ["-Qo", ...batch], { timeoutMs: 15_000 });
    for (const [path, pkg] of parsePacmanOwners(result.stdout)) owners.set(path, pkg);
  }
  return owners;
}

// ---------------------------------------------------------------------------
// 纯函数：应用组装
// ---------------------------------------------------------------------------

/** 安装目录：exe 的上溯目录，去掉末尾的 bin/sbin/lib/libexec 段。 */
export function installRoot(exec: string | null): string | null {
  if (!exec) return null;
  const dir = dirname(exec);
  const base = basename(dir);
  return base === "bin" || base === "sbin" || base === "lib" || base === "libexec"
    ? dirname(dir)
    : dir;
}

/** 应用名：优先"与 exe 基名一致"的启动项名，否则首个（跳过 NoDisplay）。 */
export function pickAppName(group: readonly AppLauncher[], exec: string | null): string {
  if (exec) {
    const base = basename(exec).toLowerCase();
    const matched = group.find((l) => l.name.toLowerCase() === base);
    if (matched) return matched.name;
  }
  const preferred = group.find((l) => !l.noDisplay) ?? group[0];
  return preferred?.name ?? exec ?? "(未命名)";
}

/** 一组共用一个可执行的应用里，挑"主入口"（无参数、非 NoDisplay 优先）。 */
function pickPrimary(apps: readonly AppEntry[]): AppEntry | undefined {
  return (
    apps.find((a) => a.launchers.some((l) => l.args.length === 0 && !l.noDisplay)) ??
    apps.find((a) => a.launchers.some((l) => !l.noDisplay)) ??
    apps[0]
  );
}

/**
 * 启动项的归并键：同一**命令**（可执行 + 字面参数）归为一个应用。
 * 不同参数的（wine 目标、Steam 游戏）保持独立。desktops 模块也用它做交叉引用。
 */
export function commandKey(exec: string | null, args: readonly string[], path: string): string {
  return exec ? [exec, ...args].join("\u0000") : `desktop\u0000${path}`;
}

/** 由启动项推出应用的稳定 id。 */
function commandId(head: AppLauncher): string {
  if (!head.exec) return `desktop:${head.path}`;
  return head.args.length ? `cmd:${head.exec} ${head.args.join(" ")}` : `exec:${head.exec}`;
}

function portOf(entry: RegistryEntry): AppPort {
  return {
    port: entry.port,
    protocol: entry.protocol,
    purpose: entry.claim?.purpose ?? null,
    listening: entry.status !== "idle",
    scope: entry.scope,
    suggested: entry.claim === null,
  };
}

function processExe(entry: RegistryEntry): string | null {
  return entry.processes.find((p) => p.exe)?.exe ?? null;
}

export interface BuildAppsInput {
  launchers: readonly AppLauncher[];
  registry: readonly RegistryEntry[];
  projects: readonly Project[];
  /** 路径 → 包名（desktop 文件与进程 exe 共用一张表）。 */
  owners: ReadonlyMap<string, string>;
  /** 路径 → 手工指派的项目 id（来自 `desktop` 表）。优先于 exe 推导。 */
  assignments: ReadonlyMap<string, number>;
}

/**
 * 把证据组装成应用列表（纯函数）。
 * 顺序：先建 GUI 应用（按 exe 归并）→ 再按项目/进程把端口挂上去。
 */
export function buildApps({
  launchers,
  registry,
  projects,
  owners,
  assignments,
}: BuildAppsInput): AppEntry[] {
  const apps: AppEntry[] = [];
  const byProject = new Map<number, AppEntry>();

  // ① GUI 应用：按解析后的**命令**（可执行 + 字面参数）归并
  //    同一命令的多个 desktop 合成一个应用；不同参数的（wine 目标、Steam 游戏）保持独立。
  const groups = new Map<string, AppLauncher[]>();
  for (const launcher of launchers) {
    const key = commandKey(launcher.exec, launcher.args, launcher.path);
    const list = groups.get(key);
    if (list) list.push(launcher);
    else groups.set(key, [launcher]);
  }

  for (const group of groups.values()) {
    const head = group[0] as AppLauncher;
    const exec = head.exec;
    const pkg = group.find((l) => l.package)?.package ?? null;

    // 归属：**手工指派**（desktop 表）优先，其次 exe 落在某个项目目录内（最长前缀）
    const assignedProjectId = group.reduce<number | null>(
      (found, item) => found ?? assignments.get(item.path) ?? null,
      null,
    );
    const derived = matchProjectByCwd(exec ?? undefined, projects);
    const projectId = assignedProjectId ?? derived?.id ?? null;
    const project = projectId !== null ? (projects.find((p) => p.id === projectId) ?? null) : null;

    const app: AppEntry = {
      id: commandId(head),
      name: pickAppName(group, exec),
      ui: ["gui"],
      exec,
      dir: project?.path ?? installRoot(exec),
      package: pkg,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      assignedProjectId,
      launchers: [...group].sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN")),
      ports: [],
      running: false,
    };
    apps.push(app);
    if (project) byProject.set(project.id, app);
  }

  // ② 端口：先按项目归属（含推断），再按进程 exe / 包归到 GUI 应用
  for (const entry of registry) {
    const projectId = entry.claim?.projectId ?? entry.suggestion?.projectId ?? null;
    if (projectId !== null) {
      let app = byProject.get(projectId);
      if (!app) {
        // 该项目尚无应用：仅当端口确实在监听时才当"Web 应用"建一行
        if (entry.status === "idle") continue;
        const project = projects.find((p) => p.id === projectId);
        if (!project) continue;
        app = {
          id: `project:${project.id}`,
          name: project.name,
          ui: ["web"],
          exec: null,
          dir: project.path,
          package: null,
          projectId: project.id,
          projectName: project.name,
          assignedProjectId: null,
          launchers: [],
          ports: [],
          running: false,
        };
        apps.push(app);
        byProject.set(project.id, app);
      }
      if (!app.ui.includes("web")) app.ui.push("web");
      app.ports.push(portOf(entry));
      continue;
    }

    const exe = processExe(entry);
    const pkg = exe ? (owners.get(exe) ?? null) : null;
    const app =
      (exe ? pickPrimary(apps.filter((a) => a.exec === exe)) : undefined) ??
      (pkg ? pickPrimary(apps.filter((a) => a.package === pkg)) : undefined);
    if (!app) continue;
    if (!app.ui.includes("web")) app.ui.push("web");
    app.ports.push(portOf(entry));
  }

  for (const app of apps) {
    app.running = app.ports.some((p) => p.listening);
    app.ports.sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
  }
  apps.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
  return apps;
}

export function appStats(items: readonly AppEntry[]): AppStats {
  return {
    apps: items.length,
    gui: items.filter((a) => a.ui.includes("gui")).length,
    web: items.filter((a) => a.ui.includes("web")).length,
    packaged: items.filter((a) => a.package !== null).length,
    unmanaged: items.filter((a) => a.ui.includes("gui") && a.package === null).length,
    running: items.filter((a) => a.running).length,
  };
}

// ---------------------------------------------------------------------------
// 对外能力
// ---------------------------------------------------------------------------

export interface ListAppsOptions {
  /** 是否包含 `NoDisplay=true`（有 desktop 文件但不进菜单）的条目。默认**排除**。 */
  includeNoDisplay?: boolean;
}

/**
 * 组装完整的应用视图（实时取证：desktop + pacman + ss + 库里的项目/登记）。
 * 默认只列"进菜单"的应用；`includeNoDisplay` 时附带无菜单项（多为文件处理器/面板）。
 */
export async function listApps(
  db: DatabaseSync,
  options: ListAppsOptions = {},
): Promise<AppsResult> {
  const all = loadLaunchers();
  const launchers = options.includeNoDisplay ? all : all.filter((l) => !l.noDisplay);
  const listening = await portsModel.listListening();
  const registry = buildRegistry(db, listening.entries);
  const projects = listProjects(db);

  const paths = [
    ...launchers.map((l) => l.path),
    ...listening.entries.flatMap((entry) =>
      entry.processes.map((p) => p.exe).filter((exe): exe is string => Boolean(exe)),
    ),
  ];
  const owners = await resolveOwners(paths);
  for (const launcher of launchers) launcher.package = owners.get(launcher.path) ?? null;

  const assignments = assignmentMap(db);
  const items = buildApps({ launchers, registry, projects, owners, assignments });
  return {
    total: items.length,
    stats: appStats(items),
    desktopDirs: desktopDirs(),
    items,
  };
}

/** 概览用的小统计（不碰数据库，供模块 `summary()`——它拿不到 db）。 */
export async function desktopStats(): Promise<{ apps: number; unmanaged: number }> {
  const launchers = loadLaunchers().filter((l) => !l.noDisplay);
  const owners = await resolveOwners(launchers.map((l) => l.path));
  for (const launcher of launchers) launcher.package = owners.get(launcher.path) ?? null;
  const items = buildApps({
    launchers,
    registry: [],
    projects: [],
    owners,
    assignments: new Map(),
  });
  return {
    apps: items.length,
    unmanaged: items.filter((a) => a.package === null).length,
  };
}
