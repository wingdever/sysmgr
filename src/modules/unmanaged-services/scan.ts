import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  EntryKind,
  RootStatus,
  RuntimeFacts,
  ServiceEntry,
} from "./types.ts";

// ---------------------------------------------------------------------------
// 发现层：~/Service 下一层的服务目录 → 一个服务的"事实快照"。
//
// 纯同步、可单测、**不落库**（与 unmanaged/scan.ts 同一分工）。
//
// 铁律：**不能按目录名判断"这是不是一个服务"**。~80% 的消息量都在证据里：
//   * 是否在跑 → 由监听进程的 exe / cwd 现场判定（在 model.ts，需要 /proc 与 ss）；
//   * 怎么启动   → 由顶层脚本 / 可执行 / npm 脚本 / compose 文件现场探测（本文件）。
// 所以本文件只负责"看目录里有什么"，把证据整理好交给 model.ts 判定。
//
// 有界：只列**一层**（绝不递归），条目数封顶、跳过隐藏项。
// 详见 docs/unmanaged-services.md。
// ---------------------------------------------------------------------------

/** 单个根接受的候选数上限。 */
export const MAX_PER_ROOT = 300;
/** 单个根最多遍历的条目数（防止面对超大目录时卡住）。 */
export const MAX_ITER_PER_ROOT = 1000;
/** 单目录内用于探测入口/配置的顶层条目上限。 */
export const MAX_PROBE_ENTRIES = 400;
/** 内容样例条数。 */
export const SAMPLE_LIMIT = 12;

export interface ScanRoot {
  path: string;
  /** 展示用（`~/Service` 比 `/home/wing/Service` 好读）。 */
  label: string;
}

/** 默认白名单根：`~/Service` —— 面向**别的软件**的未托管服务。 */
export function defaultRoots(home: string = homedir()): ScanRoot[] {
  return [{ path: join(home, "Service"), label: "~/Service" }];
}

/**
 * 生效的白名单根。
 * `SYSMGR_UNMANAGED_SERVICE_ROOTS`（冒号分隔的绝对路径）存在时**整体替换**，
 * 便于测试与本机定制；不设置则用 `defaultRoots()`。
 */
export function activeRoots(home: string = homedir()): ScanRoot[] {
  const override = process.env.SYSMGR_UNMANAGED_SERVICE_ROOTS;
  if (override) {
    return override
      .split(":")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => ({ path: part, label: part }));
  }
  return defaultRoots(home);
}

export interface ScannedService {
  path: string;
  name: string;
  /** 从哪个白名单根扫到的。 */
  source: string;
}

export interface ScanResult {
  services: ScannedService[];
  roots: RootStatus[];
  warnings: string[];
}

/** 扫描白名单根，得到服务目录清单（有界、不递归、不落库）。 */
export function scanServices(roots: readonly ScanRoot[] = activeRoots()): ScanResult {
  const services: ScannedService[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const rootStatus: RootStatus[] = [];

  for (const root of roots) {
    let exists = false;
    try {
      exists = statSync(root.path).isDirectory();
    } catch {
      exists = false;
    }
    const existing = rootStatus.find((status) => status.path === root.path);
    if (existing) {
      existing.exists = existing.exists || exists;
      continue;
    }
    rootStatus.push({ path: root.path, label: root.label, kind: "dir", exists });
    if (!exists) continue;

    let dirents;
    try {
      dirents = readdirSync(root.path, { withFileTypes: true });
    } catch {
      warnings.push(`无法读取 ${root.path}（权限？）`);
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true }));

    let taken = 0;
    let iterated = 0;
    for (const dirent of dirents) {
      if (taken >= MAX_PER_ROOT) {
        warnings.push(`${root.label} 超过 ${MAX_PER_ROOT} 项，只取前 ${MAX_PER_ROOT} 个`);
        break;
      }
      if (iterated >= MAX_ITER_PER_ROOT) break;
      iterated += 1;
      if (dirent.name.startsWith(".")) continue;
      if (!dirent.isDirectory()) continue; // 服务是一个目录；顶层文件（README 等）不算候选
      const full = join(root.path, dirent.name);
      if (seen.has(full)) continue;
      seen.add(full);
      services.push({ path: full, name: dirent.name, source: root.label });
      taken += 1;
    }
  }

  return { services, roots: rootStatus, warnings };
}

// ---------------------------------------------------------------------------
// 入口探测：怎么启动它（证据，不是结论）
// ---------------------------------------------------------------------------

const SHELL_RE = /\.(sh|bash)$/i;
const PY_RE = /\.py$/i;
const COMPOSE_RE = /^docker-compose\.ya?ml$/i;
const COMPOSE_SHORT_RE = /^compose\.ya?ml$/i;
const DOCKERFILE_RE = /^Dockerfile$/i;

/** 依赖清单（说明"这是一个服务工程"，不是软件本体）。 */
const MANIFEST_RES: RegExp[] = [
  /^package\.json$/i,
  /^pyproject\.toml$/i,
  /^requirements.*\.txt$/i,
  /^environment\.ya?ml$/i,
  /^Pipfile(\.lock)?$/i,
  /^poetry\.lock$/i,
  /^uv\.lock$/i,
  /^pnpm-lock\.yaml$/i,
  /^package-lock\.json$/i,
  /^yarn\.lock$/i,
  /^Cargo\.toml$/i,
  /^go\.mod$/i,
  /^Gemfile$/i,
  /^composer\.json$/i,
];

/** 配置文件（事实展示用；**不作为归类依据**——见 docs §3）。 */
const CONFIG_RES: RegExp[] = [
  /\.(toml|ya?ml|ini|cfg|conf|properties)$/i,
  /^\.?env(\..+)?$/i,
  /^config/i,
  /^settings/i,
  /\.json$/i,
];

function isManifest(name: string): boolean {
  return MANIFEST_RES.some((re) => re.test(name));
}

function isConfig(name: string): boolean {
  if (isManifest(name)) return false;
  if (COMPOSE_RE.test(name) || COMPOSE_SHORT_RE.test(name) || DOCKERFILE_RE.test(name)) return false;
  return CONFIG_RES.some((re) => re.test(name));
}

/** 名字像"启动入口"吗（start/run/serve/main/app/api/launch/boot…）—— 只作排序提示。 */
export function looksLikeLauncher(name: string): boolean {
  const base = name.replace(/\.[^.]+$/, "").toLowerCase();
  return /^(start|run|serve|server|main|app|api|launch|boot|entry|service)/.test(base) ||
    base.includes("serve") ||
    base.includes("api");
}

function readNpmScripts(dir: string): string[] {
  try {
    const raw = readFileSync(join(dir, "package.json"), "utf8");
    if (raw.length > 1024 * 1024) return [];
    const json = JSON.parse(raw) as { scripts?: unknown };
    if (typeof json.scripts !== "object" || json.scripts === null) return [];
    return Object.keys(json.scripts as Record<string, unknown>);
  } catch {
    return [];
  }
}

/**
 * 从目录里探测"怎么启动它"。**只读顶层、只看名字与 package.json 的 scripts**，
 * ⛔ **绝不执行任何东西**、不解析 shell 内容（等于运行未知代码）。
 */
export function detectEntrypoints(dir: string, names: readonly string[]): ServiceEntry[] {
  const out: ServiceEntry[] = [];
  const seen = new Set<string>();

  const push = (entry: ServiceEntry): void => {
    const key = `${entry.kind}:${entry.path}:${entry.command}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };

  for (const name of names) {
    if (COMPOSE_RE.test(name) || COMPOSE_SHORT_RE.test(name)) {
      push({ path: name, kind: "docker", command: `docker compose -f ${name} up`, likely: true });
    } else if (DOCKERFILE_RE.test(name)) {
      push({ path: name, kind: "docker", command: "docker build -t <name> .", likely: true });
    }
  }

  for (const script of readNpmScripts(dir)) {
    push({
      path: "package.json",
      kind: "npm",
      command: `npm run ${script}`,
      likely: /^(start|serve|dev|run)/i.test(script),
    });
  }

  for (const name of names) {
    if (PY_RE.test(name)) {
      push({ path: name, kind: "python", command: `python ${name}`, likely: looksLikeLauncher(name) });
    } else if (SHELL_RE.test(name)) {
      push({ path: name, kind: "shell", command: `bash ${name}`, likely: looksLikeLauncher(name) });
    }
  }

  // 其它顶层可执行文件（可执行位）—— 脚本已在上一步处理
  for (const name of names) {
    if (PY_RE.test(name) || SHELL_RE.test(name)) continue;
    if (isManifest(name) || isConfig(name)) continue;
    try {
      const stat = statSync(join(dir, name));
      if (!stat.isFile()) continue;
      if ((stat.mode & 0o111) === 0) continue;
      push({ path: name, kind: "exec", command: `./${name}`, likely: looksLikeLauncher(name) });
    } catch {
      // 读不到就跳过
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// 事实快照：顶层内容 + 入口 + 运行时 + 配置 / 清单
// ---------------------------------------------------------------------------

export interface ServiceFacts {
  entries: number;
  sample: string[];
  entrypoints: ServiceEntry[];
  runtime: RuntimeFacts;
  configs: string[];
  manifests: string[];
}

function detectRuntime(dir: string, names: readonly string[]): RuntimeFacts {
  const venvs: string[] = [];
  let hasVenv = false;
  for (const name of names) {
    const full = join(dir, name);
    try {
      if (name === "pyvenv.cfg") {
        hasVenv = true;
        venvs.push(".");
        continue;
      }
      if (lstatSync(full).isSymbolicLink()) continue;
      if (!statSync(full).isDirectory()) continue;
      if (statSync(join(full, "pyvenv.cfg")).isFile()) {
        hasVenv = true;
        venvs.push(name);
      }
    } catch {
      // 读不到就跳过
    }
  }
  return { hasVenv, venvs };
}

/** 读取一个服务目录的事实快照（有界、只顶层、不落库）。 */
export function inspectService(dir: string): ServiceFacts | null {
  let all: string[];
  try {
    all = readdirSync(dir);
  } catch {
    return null;
  }
  all.sort((a, b) => a.localeCompare(b, "zh-Hans-CN", { numeric: true }));
  const probe = all.slice(0, MAX_PROBE_ENTRIES);
  const visible = all.filter((name) => !name.startsWith("."));

  return {
    entries: all.length,
    sample: visible.slice(0, SAMPLE_LIMIT),
    entrypoints: detectEntrypoints(dir, probe),
    runtime: detectRuntime(dir, probe),
    configs: probe.filter(isConfig),
    manifests: probe.filter(isManifest),
  };
}

/** 供模型层复用的入口类型集合（避免在别处硬编码字符串）。 */
export const ENTRY_KINDS: readonly EntryKind[] = ["shell", "python", "npm", "docker", "exec"];
