import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { CandidateForm, CandidateKind, ContentSniff, RootStatus } from "./types.ts";

// ---------------------------------------------------------------------------
// 发现层：白名单根 → 候选（纯同步、可单测、**不落库**）
//
// 铁律：**不能按目录名判断归属**。实测 `/opt` 下 19 个目录里 17 个是 pacman
// （AUR）拥有的——按目录名猜"外部 / 未托管"会两头出错，还会诱导你去手删
// AUR 包的文件（正确做法是 `pacman -R`）。归属必须现场问（见 classify）。
//
// 有界：每个根只列**一层**（绝不递归全盘）、条目数封顶、跳过隐藏项。
// 所以 `~/flutter-sdk` 这类"根本身即软件"的用 kind="self" 单独声明。
// 详见 docs/unmanaged.md。
// ---------------------------------------------------------------------------

export type RootKind =
  /** 列出其**下一层子目录**作为候选（如 ~/Software、/opt）。 */
  | "dir"
  /** 列出其**顶层 `*.AppImage` 文件**作为候选（不递归）。 */
  | "appimage"
  /** 列出其**顶层可执行文件/符号链接**作为候选（PATH 目录，如 ~/.local/bin）。 */
  | "bin"
  /** **根自身**就是一个候选（下载解压出来的 SDK，如 ~/flutter-sdk）。 */
  | "self";

export interface ScanRoot {
  path: string;
  /** 展示用（`~/Software` 比 `/home/wing/Software` 好读）。 */
  label: string;
  kind: RootKind;
}

/** 单个根接受的候选数上限。 */
export const MAX_PER_ROOT = 300;
/** 单个根最多遍历的条目数（防止面对超大目录时卡住）。 */
export const MAX_ITER_PER_ROOT = 1000;

/** 默认白名单根。`SYSMGR_UNMANAGED_ROOTS` 可整体覆盖（见 activeRoots）。 */
export function defaultRoots(home: string = homedir()): ScanRoot[] {
  return [
    { path: join(home, "Software"), label: "~/Software", kind: "dir" },
    // 注意：`~/Service` **不在这里**。它是"面向**别的软件**的未托管**服务**"
    // （数据库 / 推理引擎 / 后台核心），已归 `unmanaged-services` 模块专门管
    // （它要看启动入口 / 运行态 / 监听端口，与"未托管软件"不是同一个问题）。
    // 见 docs/unmanaged-services.md 与 docs/unmanaged.md §1。
    { path: join(home, "Applications"), label: "~/Applications", kind: "dir" },
    { path: join(home, "apps"), label: "~/apps", kind: "dir" },
    { path: join(home, "opt"), label: "~/opt", kind: "dir" },
    { path: "/opt", label: "/opt", kind: "dir" },

    { path: join(home, ".local", "bin"), label: "~/.local/bin", kind: "bin" },
    { path: join(home, "bin"), label: "~/bin", kind: "bin" },

    // 顶层 AppImage（只列一层；Downloads 里常年躺着"下载完就没管过"的）
    { path: join(home, "Applications"), label: "~/Applications", kind: "appimage" },
    { path: join(home, "Downloads"), label: "~/Downloads", kind: "appimage" },
    { path: join(home, "Desktop"), label: "~/Desktop", kind: "appimage" },
    { path: join(home, "Software"), label: "~/Software", kind: "appimage" },

    // 下载解压出来的 SDK / 工具链：根自身即软件
    { path: join(home, "flutter-sdk"), label: "~/flutter-sdk", kind: "self" },
    { path: join(home, "Android"), label: "~/Android", kind: "self" },
    { path: join(home, "SDK"), label: "~/SDK", kind: "self" },
    { path: join(home, "STM32Cube"), label: "~/STM32Cube", kind: "self" },
    { path: join(home, "STM32CubeMX"), label: "~/STM32CubeMX", kind: "self" },
  ];
}

/**
 * 生效的白名单根。
 * `SYSMGR_UNMANAGED_ROOTS`（冒号分隔的绝对路径）存在时**整体替换**为一批 dir 根——
 * 便于测试与本机定制；不设置则用 `defaultRoots()`。
 */
export function activeRoots(home: string = homedir()): ScanRoot[] {
  const override = process.env.SYSMGR_UNMANAGED_ROOTS;
  if (override) {
    return override
      .split(":")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => ({ path: resolve(part), label: part, kind: "dir" as const }));
  }
  return defaultRoots(home);
}

export interface ScannedEntry {
  path: string;
  name: string;
  form: CandidateForm;
  /** 从哪个白名单根扫到的。 */
  source: string;
  /** 符号链接的解析目标（绝对路径）；非符号链接为 null。 */
  linkTarget: string | null;
}

export interface ScanResult {
  entries: ScannedEntry[];
  roots: RootStatus[];
  warnings: string[];
}

/** 读符号链接的**绝对**解析目标；非符号链接或读不到返回 null。 */
export function readLink(path: string): string | null {
  try {
    if (!lstatSync(path).isSymbolicLink()) return null;
    return resolve(dirname(path), readlinkSync(path));
  } catch {
    return null;
  }
}

function isExecutable(path: string): boolean {
  try {
    return (statSync(path).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** 扫描白名单根，得到候选清单（有界、不递归、不落库）。 */
export function scan(roots: readonly ScanRoot[] = activeRoots()): ScanResult {
  const entries: ScannedEntry[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  // 同一个路径可以有多个规格（如 ~/Software 既列子目录、又收顶层 AppImage）。
  // 对外按**路径**合并，否则界面上会出现两遍同一个根。
  const rootMap = new Map<string, RootStatus>();
  const markRoot = (root: ScanRoot, exists: boolean): void => {
    const existing = rootMap.get(root.path);
    if (existing) {
      existing.exists = existing.exists || exists;
      if (!existing.kind.split("+").includes(root.kind)) existing.kind = `${existing.kind}+${root.kind}`;
      return;
    }
    rootMap.set(root.path, { path: root.path, label: root.label, kind: root.kind, exists });
  };

  const push = (entry: ScannedEntry): boolean => {
    if (seen.has(entry.path)) return false;
    seen.add(entry.path);
    entries.push(entry);
    return true;
  };

  for (const root of roots) {
    let exists = false;
    try {
      exists = statSync(root.path).isDirectory();
    } catch {
      exists = false;
    }
    markRoot(root, exists);
    if (!exists) continue;

    if (root.kind === "self") {
      push({
        path: root.path,
        name: basename(root.path),
        form: "dir",
        source: root.label,
        linkTarget: null,
      });
      continue;
    }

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

      const full = join(root.path, dirent.name);
      if (root.kind === "dir") {
        if (!dirent.isDirectory()) continue;
        if (push({ path: full, name: dirent.name, form: "dir", source: root.label, linkTarget: null })) {
          taken += 1;
        }
      } else if (root.kind === "appimage") {
        if (!/\.appimage$/i.test(dirent.name)) continue;
        if (!dirent.isFile() && !dirent.isSymbolicLink()) continue;
        const entry: ScannedEntry = {
          path: full,
          name: dirent.name,
          form: "file",
          source: root.label,
          linkTarget: readLink(full),
        };
        if (push(entry)) taken += 1;
      } else {
        // bin：PATH 目录里的可执行文件（含符号链接）
        if (!dirent.isFile() && !dirent.isSymbolicLink()) continue;
        const target = readLink(full);
        if (!isExecutable(target ?? full)) continue;
        const entry: ScannedEntry = {
          path: full,
          name: dirent.name,
          form: "exec",
          source: root.label,
          linkTarget: target,
        };
        if (push(entry)) taken += 1;
      }
    }
  }

  return { entries, roots: [...rootMap.values()], warnings };
}

// ---------------------------------------------------------------------------
// 内容快照（目录候选才有）：让"这是什么"一眼可见，而不是只给个路径
// ---------------------------------------------------------------------------

const SOURCE_STRONG = [
  ".git",
  "package.json",
  "tsconfig.json",
  "go.mod",
  "Cargo.toml",
  "pyproject.toml",
  "setup.py",
  "pom.xml",
  "build.gradle",
  "flake.nix",
];
const SOURCE_WEAK = [
  "README.md",
  "readme.md",
  "readme.txt",
  "LICENSE",
  "license",
  "Makefile",
  "CMakeLists.txt",
  "index.html",
];
const SOURCE_DIRS = ["src", "lib", "tests", "test", "docs", "app"];

/**
 * 目录内容快照。**有界**：只列顶层、只探测前 50 个的符号链接属性。
 *
 * `looksLikeSource` 是**弱信号**（实测只能认出本机 6 个源码目录里的 3 个：
 * 空目录、只有一个 main.py 的目录都认不出），只用来提示，
 * "登记为项目"按钮对**所有**目录候选都开放。详见 docs/unmanaged.md。
 */
/**
 * 目录**本身**是不是一个 Python 虚拟环境（顶层有 `pyvenv.cfg`）。
 *
 * 为什么单独认它：虚拟环境是**派生环境**——`bin/` 里的入口脚本与 shebang 写死了
 * 绝对路径，**搬动即坏**。所以「把它移到 ~/Software」对它永远不是答案；
 * 它也不该被拿去跟 pacman / 项目比"谁拥有我"（它不属于任何软件包）。
 * 详见 docs/unmanaged.md。
 */
export function isVenv(dir: string): boolean {
  try {
    return statSync(join(dir, "pyvenv.cfg")).isFile();
  } catch {
    return false;
  }
}

export function sniffDir(dir: string): ContentSniff | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const set = new Set(names);
  const strong = SOURCE_STRONG.filter((marker) => set.has(marker));
  const weak = SOURCE_WEAK.filter((marker) => set.has(marker));
  const dirs = SOURCE_DIRS.filter((marker) => set.has(marker));
  const sourceMarkers = [...strong, ...weak, ...dirs.map((d) => `${d}/`)];

  const visible = names.filter((name) => !name.startsWith(".")).sort((a, b) =>
    a.localeCompare(b, "zh-Hans-CN", { numeric: true }),
  );

  const probe = visible.slice(0, 50);
  let links = 0;
  for (const name of probe) {
    try {
      if (lstatSync(join(dir, name)).isSymbolicLink()) links += 1;
    } catch {
      // 读不到就不算符号链接
    }
  }

  // 虚拟环境探测：**隐藏项也要看** —— 最常见的名字恰恰是 `.venv`。
  // 同样有界（前 50 项）；名字不限（`.venv` / `venv` / `fwenv` / `vllm_env`…），
  // 判据只有一个：那是个目录、且里面有 pyvenv.cfg。
  let containsVenv = false;
  for (const name of names.slice(0, 50)) {
    const full = join(dir, name);
    try {
      if (!lstatSync(full).isSymbolicLink() && statSync(full).isDirectory() && isVenv(full)) {
        containsVenv = true;
        break;
      }
    } catch {
      // 读不到就跳过
    }
  }

  let hasBinDir = false;
  if (set.has("bin")) {
    try {
      hasBinDir = statSync(join(dir, "bin")).isDirectory();
    } catch {
      hasBinDir = false;
    }
  }

  return {
    entries: names.length,
    sample: visible.slice(0, 12),
    allSymlinks: probe.length >= 2 && links === probe.length,
    looksLikeSource:
      strong.length > 0 ||
      weak.length >= 2 ||
      (weak.length >= 1 && dirs.length >= 1) ||
      (set.has("index.html") && weak.length >= 1),
    sourceMarkers,
    hasBinDir,
    hasExe: visible.some((name) => name.toLowerCase().endsWith(".exe")),
    isVenv: isVenv(dir),
    containsVenv,
  };
}

// ---------------------------------------------------------------------------
// 版本：只读**清单文件 / 文件名**，绝不执行 `<bin> --version`
// ---------------------------------------------------------------------------

export interface VersionInfo {
  version: string;
  source: string;
}

function readJsonVersion(file: string): string | null {
  try {
    const raw = readFileSync(file, "utf8");
    if (raw.length > 1024 * 1024) return null; // 太大就不看了
    const json = JSON.parse(raw) as { version?: unknown };
    const version = json.version;
    if (typeof version === "string" && version.trim()) return version.trim();
    return null;
  } catch {
    return null;
  }
}

/** 从目录里的清单文件推版本（Electron 打包应用 → `resources/app/package.json`）。 */
export function detectDirVersion(dir: string): VersionInfo | null {
  const candidates: Array<[string, string]> = [
    [join(dir, "resources", "app", "package.json"), "resources/app/package.json"],
    [join(dir, "package.json"), "package.json"],
    [join(dir, "app", "package.json"), "app/package.json"],
  ];
  for (const [file, source] of candidates) {
    const version = readJsonVersion(file);
    if (version) return { version, source };
  }
  return null;
}

/** 从 AppImage 文件名推版本（`ZCode-3.14.3-linux-x64.AppImage` → `3.14.3`）。 */
export function appImageVersion(filename: string): string | null {
  const stem = filename.replace(/\.appimage$/i, "");
  const match = /(?:^|[-_])v?(\d+\.\d+(?:\.\d+)*)/.exec(stem);
  return match?.[1] ?? null;
}

// ---------------------------------------------------------------------------
// 归类（纯函数）：证据优先，绝不按目录名猜
// ---------------------------------------------------------------------------

export interface ProjectRef {
  id: number;
  name: string;
  path: string;
}

export interface ClassifyInput {
  entry: ScannedEntry;
  /** 路径 → pacman 包名（`pacman -Qo` 的结果）。 */
  owners: ReadonlyMap<string, string>;
  projects: readonly ProjectRef[];
  content: ContentSniff | null;
}

export interface Classification {
  kind: CandidateKind;
  reason: string;
  owner: string | null;
  projectId: number | null;
}

/** 其它包管理器的痕迹（从符号链接目标里认出来）。 */
const MANAGERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\/node_modules\//, "npm"],
  [/\/pipx\/venvs\//, "pipx"],
  [/\/share\/uv\/|\/uv\/python\//, "uv"],
  [/\/\.cargo\//, "cargo"],
  [/\/flatpak\//, "flatpak"],
  [/\/\.venvs?\//, "venv"],
];

export function managerFor(target: string | null): string | null {
  if (!target) return null;
  for (const [pattern, name] of MANAGERS) if (pattern.test(target)) return name;
  return null;
}

/** 路径是否落在某个项目目录内（含等于）；多个命中取**最长前缀**。 */
export function matchProject(
  path: string,
  projects: readonly ProjectRef[],
): ProjectRef | null {
  let best: ProjectRef | null = null;
  for (const project of projects) {
    const dir = project.path.replace(/\/+$/, "");
    if (!dir) continue;
    if (path !== dir && !path.startsWith(`${dir}/`)) continue;
    if (!best || dir.length > best.path.replace(/\/+$/, "").length) best = project;
  }
  return best;
}

/** 归类一个候选。顺序即优先级：pacman → 项目 → 其它管理器 → 虚拟环境 → 链接农场 → 未托管。 */
export function classify(input: ClassifyInput): Classification {
  const { entry, owners, projects, content } = input;

  const pkg = owners.get(entry.path);
  if (pkg) {
    return {
      kind: "pacman",
      owner: pkg,
      projectId: null,
      reason: `由 pacman 包 ${pkg} 拥有（若来自 AUR，就是 packages 里的「外部包」）`,
    };
  }

  const project = matchProject(entry.path, projects);
  if (project) {
    return {
      kind: "project",
      owner: project.name,
      projectId: project.id,
      reason: `位于已登记项目「${project.name}」的目录内`,
    };
  }

  const manager = managerFor(entry.linkTarget);
  if (manager) {
    return {
      kind: "toolchain",
      owner: manager,
      projectId: null,
      reason: `由 ${manager} 管理（入口指向 ${entry.linkTarget}）`,
    };
  }

  if (content?.isVenv) {
    return {
      kind: "venv",
      owner: "venv",
      projectId: null,
      reason:
        "Python 虚拟环境（顶层有 pyvenv.cfg）—— 是**运行时环境**，不是软件本体；" +
        "入口脚本写死了绝对路径，**搬动即坏**；删了可用 pip/uv 重建",
    };
  }

  if (content?.allSymlinks) {
    return {
      kind: "linkfarm",
      owner: null,
      projectId: null,
      reason: "内容几乎全是符号链接 —— 这是入口目录，不是软件本体",
    };
  }

  return {
    kind: "unmanaged",
    owner: null,
    projectId: null,
    reason: "pacman 不认识，也没发现其它管理器在管",
  };
}
