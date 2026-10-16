/**
 * apps 模块的领域类型。
 *
 * 注意：这里**没有** `App` 实体表——应用是"主体 × 界面面"的**聚合视图**，
 * 不落库。详见 docs/apps.md。
 */

/** 界面类型：gui（有 desktop 启动项）/ web（有监听端口的项目）。 */
export type AppUi = "gui" | "web";

/** 一个 .desktop 启动项（实时从文件系统枚举，不落库）。 */
export interface AppLauncher {
  /** .desktop 文件绝对路径。 */
  path: string;
  /** Name=（显示名，按 locale 取）。 */
  name: string;
  /** Icon=（可能是图标名，也可能是绝对路径）。 */
  icon: string | null;
  /** Categories=（已按 `;` 拆分）。 */
  categories: string[];
  /** Terminal=true。 */
  terminal: boolean;
  /** NoDisplay=true（不在菜单显示，多为辅助项）。 */
  noDisplay: boolean;
  /** 原始 Exec= 行。 */
  execRaw: string;
  /** 解析后的可执行绝对路径；解析不出为 null。 */
  exec: string | null;
  /** 去掉字段码与 `env` 前缀后的**字面参数**（参与"同一应用"归并）。 */
  args: string[];
  /** 拥有该 desktop 文件的包（pacman -Qo）；无主为 null。 */
  package: string | null;
}

/** 应用占用的一个端口（来自 ports 的实时监听 / 登记结论）。 */
export interface AppPort {
  port: number;
  protocol: string;
  /** 用途（port_claim.purpose）；未登记为 null。 */
  purpose: string | null;
  /** 是否正在监听。 */
  listening: boolean;
  /** 绑定范围（仅监听时有）：loopback | any | other。 */
  scope: string | null;
  /** 归属只是推断（尚无 port_claim 结论）。 */
  suggested: boolean;
}

/** 一个"应用"：主体（包 / 目录 / 项目）× 界面面（desktop / 端口）。 */
export interface AppEntry {
  /** 稳定键：`exec:<可执行>` / `desktop:<desktop 路径>` / `project:<id>`。 */
  id: string;
  /** 显示名（取与 exe 基名一致的启动项；否则首个）。 */
  name: string;
  /** 界面类型（可同时具备，如 VSCode GUI + 调试端口）。 */
  ui: AppUi[];
  /** 可执行文件绝对路径。 */
  exec: string | null;
  /** 安装目录：命中项目时为项目目录，否则由 exec 上溯。 */
  dir: string | null;
  /** 拥有该应用的 pacman 包；无主为 null。 */
  package: string | null;
  /** 关联的 sysmgr 项目（= 手工指派，否则 exe 推导）。 */
  projectId: number | null;
  projectName: string | null;
  /** 手工指派到的项目（来自 `desktop` 表）；`null` 表示未指派、归属靠推导。 */
  assignedProjectId: number | null;
  /** GUI 启动项（可能多个，如 alacritty 两个 desktop）。 */
  launchers: AppLauncher[];
  /** 占用的端口。 */
  ports: AppPort[];
  /** 是否有正在监听的端口。 */
  running: boolean;
}

export interface AppStats {
  apps: number;
  gui: number;
  web: number;
  /** 有 pacman 包归属。 */
  packaged: number;
  /** 有 GUI 但**无** pacman 包（解压安装 / 手工放置）。 */
  unmanaged: number;
  running: number;
}

export interface AppsResult {
  total: number;
  stats: AppStats;
  /** 本次扫描的 desktop 目录（便于排错）。 */
  desktopDirs: string[];
  items: AppEntry[];
}
