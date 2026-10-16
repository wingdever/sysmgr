/**
 * desktops 模块的领域类型。
 *
 * 这里**没有表**：.desktop 文件是系统状态，全部实时读取、不落库。
 * 本模块是 apps 的"证据原样视图"——apps 只列进菜单的应用，会丢弃
 * NoDisplay / 非 Application / 缺字段的条目；本模块把它们**全部**列出。
 * 详见 docs/desktops.md。
 */

/** 为什么这个 .desktop 进/没进「应用」页。 */
export type DesktopStatus =
  | "app" // 合法 Application 且进菜单 → 会出现在应用页
  | "no-display" // 合法但 NoDisplay=true → 应用页默认不显示
  | "hidden" // Hidden=true（声明为"已删除"）
  | "not-application" // Type≠Application（如 Link）
  | "invalid"; // 缺 [Desktop Entry] / Exec / Name，或读不到

/** 一个 .desktop 文件的观察结果（全部实时读取，不落库）。 */
export interface DesktopFile {
  /** .desktop 文件绝对路径。 */
  path: string;
  /** Name=（按 locale 取）；缺失为 null。 */
  name: string | null;
  /** Icon=（图标名或绝对路径）。 */
  icon: string | null;
  /** Type=。 */
  type: string | null;
  /** 原始 Exec= 行（可能为空串）。 */
  execRaw: string;
  /** 解析后的可执行绝对路径；解析不出为 null。 */
  exec: string | null;
  /** 去掉字段码与 `env` 前缀后的**字面参数**。 */
  args: string[];
  terminal: boolean;
  noDisplay: boolean;
  hidden: boolean;
  categories: string[];
  /** 拥有该 desktop 文件的 pacman 包；无主为 null。 */
  package: string | null;
  /** 归属应用（与「应用」页同口径）；未归入为 null。 */
  appId: string | null;
  appName: string | null;
  status: DesktopStatus;
  /** 未进应用页的原因（status≠app/no-display 时）。 */
  reason: string | null;
}

export interface DesktopStats {
  /** 全部 .desktop 文件数。 */
  total: number;
  /** 进菜单（status=app）。 */
  apps: number;
  /** NoDisplay=true。 */
  noDisplay: number;
  /** Hidden=true。 */
  hidden: number;
  /** Type≠Application。 */
  notApplication: number;
  /** 其余无效条目。 */
  invalid: number;
  /** 无 pacman 包归属。 */
  unmanaged: number;
  /** 未归入任何应用（如全是无菜单项）。 */
  orphan: number;
}

export interface DesktopsResult {
  total: number;
  stats: DesktopStats;
  /** 本次扫描的 desktop 目录（便于排错）。 */
  desktopDirs: string[];
  items: DesktopFile[];
}
