/**
 * unmanaged 模块的领域类型。
 *
 * 注意：这里**没有** `UnmanagedSoftware` 实体表——候选清单是**实时扫描**的结果，
 * 不落库。库里只有一张稀疏挂靠表 `unmanaged`（结论 / 备注 / 归属项目）。
 * 详见 docs/unmanaged.md。
 */

/** 用户结论：保留 / 待清理。没有记录 = 未确认。 */
export type Verdict = "keep" | "cleanup";

/**
 * 候选的归类。**由证据决定，不由目录名决定**——
 * 实测 `/opt` 下 19 个目录里 17 个其实是 pacman（AUR）拥有的，按目录名猜会全错。
 */
export type CandidateKind =
  /** 已被 pacman 拥有（含 AUR「外部包」）→ 不属本模块，去 packages 看 */
  | "pacman"
  /** 命中已登记项目的路径 → 去 projects 看 */
  | "project"
  /** 由别的包管理器管（npm / pipx / uv / cargo / flatpak）→ 有主，但不是 pacman */
  | "toolchain"
  /** Python 虚拟环境（派生环境）→ 不是软件本体；**不可搬动**，删了可重建 */
  | "venv"
  /** 入口目录：内容几乎全是符号链接（如 ~/Software/bin）→ 不是软件本体 */
  | "linkfarm"
  /** 真·未托管：pacman 不认识、也不归任何已知管理器 */
  | "unmanaged";

/** 候选是一个目录、一个 AppImage 文件，还是 PATH 里的一个可执行文件。 */
export type CandidateForm = "dir" | "file" | "exec";

/** 让某个软件"能被运行"的入口。 */
export interface EntryPoint {
  /** 入口的绝对路径（PATH 目录里的文件/符号链接，或 .desktop 文件）。 */
  path: string;
  kind: "bin" | "desktop";
  /** bin 入口的解析目标（符号链接 → 真实文件）；非符号链接或 desktop 为 null。 */
  target: string | null;
  /** desktop 入口的显示名。 */
  label: string | null;
}

/** 目录内容快照（有界；文件候选为 null）。 */
export interface ContentSniff {
  /** 顶层条目数（有界统计）。 */
  entries: number;
  /** 顶层条目样例（供人一眼判断"这是什么"）。 */
  sample: string[];
  /** 顶层几乎全是符号链接（≥2 个且全部）→ 链接农场。 */
  allSymlinks: boolean;
  /** 疑似你自己写的源码（**弱信号，仅作提示**）。 */
  looksLikeSource: boolean;
  /** 命中的源码标记（说明为什么觉得像源码）。 */
  sourceMarkers: string[];
  /** 顶层有 bin/ 子目录（放可执行文件的惯例）。 */
  hasBinDir: boolean;
  /** 顶层有 *.exe（Windows 程序 / wine 目标）。 */
  hasExe: boolean;
  /** **本目录自己就是**一个 Python 虚拟环境（顶层有 `pyvenv.cfg`）。 */
  isVenv: boolean;
  /** 本目录**含有** Python 虚拟环境（某个子目录里有 `pyvenv.cfg`，如 `.venv/`）。 */
  containsVenv: boolean;
}

/** 一个候选（实时推导的字段 + 库里查到的结论字段）。 */
export interface UnmanagedItem {
  /** 绝对路径（自然键）。 */
  path: string;
  /** 显示名（目录名 / 文件名）。 */
  name: string;
  /** 从哪个白名单根扫到的（说明"为什么会出现在这里"）。 */
  source: string;
  form: CandidateForm;
  kind: CandidateKind;
  /** 归类依据（人类可读的一句话）。 */
  reason: string;
  /** 拥有者：pacman 包名 / 项目名 / 管理器名；无主为 null。 */
  owner: string | null;
  /** 实时推导的版本；推不出为 null。 */
  version: string | null;
  /** 版本来自哪里（如「resources/app/package.json」/「文件名」）。 */
  versionSource: string | null;
  /** 内容快照；文件候选为 null。 */
  content: ContentSniff | null;
  /** 入口：符号链接农场指向它的链接、关联的 .desktop 启动项。 */
  entrypoints: EntryPoint[];
  /** 正在运行（有进程 exe 落在此路径下）。 */
  running: boolean;
  // ---- 以下来自 `unmanaged` 表（用户知识） ----
  /** 结论；未确认为 null。 */
  verdict: Verdict | null;
  note: string;
  projectId: number | null;
  projectName: string | null;
  /** 库里是否有这一行（= 你做过任何一件事）。 */
  recorded: boolean;
}

export interface InventoryStats {
  /** 扫描到的候选总数（含已排除的）。 */
  total: number;
  /** 真·未托管（kind=unmanaged）数量 —— 本模块真正要你判断的那批。 */
  unmanaged: number;
  /** 其中尚未确认的。 */
  pending: number;
  keep: number;
  cleanup: number;
  /** 已由 pacman / 项目 / 其它管理器排除的。 */
  excluded: number;
}

/** 本次扫描用到的白名单根及其存在情况（界面要显示"扫了哪里"）。 */
export interface RootStatus {
  path: string;
  label: string;
  kind: string;
  exists: boolean;
}

export interface InventoryResult {
  home: string;
  roots: RootStatus[];
  stats: InventoryStats;
  items: UnmanagedItem[];
  /** 未能读到的根（权限等），供界面提示。 */
  warnings: string[];
}

/** 单项详情（比列表多：大小、监听端口、同名项目提示）。 */
export interface ItemDetail {
  item: UnmanagedItem;
  /** `du -sh` 等价物；**按需计算**（可能很慢，故不参与扫描）。 */
  sizeBytes: number | null;
  /** 此软件的进程正在监听的端口。 */
  ports: Array<{ port: number; protocol: string; scope: string | null }>;
  /**
   * 同名但路径不同的已登记项目。
   * 典型：目录 `~/Software/Seer2` vs 项目 `seer2`（路径 `~/Projects/Games/seer2`）——
   * 这种关系只有你知道，界面只负责提醒。
   */
  nameClashProjects: Array<{ id: number; name: string; path: string | null }>;
}

/** 库里的一行（挂靠表记录）。 */
export interface UnmanagedRecord {
  id: number;
  path: string;
  verdict: Verdict | null;
  note: string;
  projectId: number | null;
  createdAt: number;
  updatedAt: number;
}
