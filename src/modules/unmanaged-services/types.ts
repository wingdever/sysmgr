/**
 * unmanaged-services 模块的领域类型。
 *
 * 「未托管服务」= **systemd 不管、pacman 也不认识**、放在 `~/Service` 下的常驻服务
 * （数据库 / 推理引擎 / 后台核心这类，消费者是**别的程序**而非人）。
 * 与 `unmanaged` 模块（未托管**软件**，消费者是**人**）是同一条边界的另一格。
 *
 * 注意：这里**没有**服务实体表——清单是**实时扫描**的结果，不落库。
 * 库里只有一张稀疏挂靠表 `unmanaged_service`（备注 / 启动方式 / 归属项目）。
 * 详见 docs/unmanaged-services.md。
 */

/**
 * 服务的生命迹象。**由证据决定**：
 * - `running`：此刻有进程在跑（`exe` 或 `cwd` 落在服务目录内，或有监听端口）；
 * - `stopped`：没在跑，但探测到了启动入口（脚本 / 可执行 / npm 脚本 / compose 文件）；
 * - `unknown`：没在跑、也没探测到入口 —— 需要你亲眼看看（可手填启动方式）。
 */
export type ServiceState = "running" | "stopped" | "unknown";

/** 探测到的入口类型。 */
export type EntryKind =
  /** shell 脚本（`*.sh` / `*.bash` / 以 start·run·serve 命名的可执行）。 */
  | "shell"
  /** Python 脚本（`*.py`）。 */
  | "python"
  /** `package.json` 里的 npm script。 */
  | "npm"
  /** `docker-compose*.y*ml` / `compose*.y*ml` / `Dockerfile`。 */
  | "docker"
  /** 其它顶层可执行文件。 */
  | "exec";

/** 一个可能的"怎么启动它"。 */
export interface ServiceEntry {
  /** 相对服务目录的路径（多为文件名，如 `test_openai_api.py`）。 */
  path: string;
  kind: EntryKind;
  /** 可读的启动方式（如 `python test_openai_api.py` / `npm run start`）。 */
  command: string;
  /** 名字像"启动入口"（start/run/serve/main/app/server/api…）—— 只是排序提示。 */
  likely: boolean;
}

/** 运行时事实（都是推导出来的，不入库）。 */
export interface RuntimeFacts {
  /** 目录里有 Python 虚拟环境（顶层直接有 pyvenv.cfg，或顶层子目录里有）。 */
  hasVenv: boolean;
  /** 虚拟环境的相对路径（如 `.venv` / `fwenv`）。 */
  venvs: string[];
}

/** 一个候选服务的完整视图（推导字段 + 库里查到的用户知识字段）。 */
export interface UnmanagedService {
  /** 绝对路径（自然键）。 */
  path: string;
  /** 显示名（目录名）。 */
  name: string;
  state: ServiceState;
  /** 归类依据的人话（直接显示在界面上）。 */
  reason: string;
  /** 正在运行。 */
  running: boolean;
  /** 该服务的进程正在监听的端口（按 `exe` 与 `cwd` 匹配）。 */
  ports: Array<{ port: number; protocol: string; scope: string | null }>;
  /** 探测到的启动入口（可能为空）。 */
  entrypoints: ServiceEntry[];
  /** 顶层内容样例（有界、不含隐藏项）。 */
  sample: string[];
  /** 顶层条目数。 */
  entries: number;
  /** 运行时（虚拟环境）。 */
  runtime: RuntimeFacts;
  /** 顶层配置文件（事实，不是结论）。 */
  configs: string[];
  /** 依赖清单（requirements*.txt / pyproject.toml / package.json …）。 */
  manifests: string[];
  // ---- 以下来自 `unmanaged_service` 表（用户知识） ----
  note: string;
  /** 人补的启动方式（自动探测不到时用）。 */
  startHint: string;
  projectId: number | null;
  projectName: string | null;
  /** 库里是否有这一行（= 你做过任何一件事）。 */
  recorded: boolean;
}

export interface InventoryStats {
  /** 扫描到的服务目录总数。 */
  total: number;
  running: number;
  stopped: number;
  unknown: number;
  /** 尚未做任何记录（note / startHint / projectId 全空）的。 */
  pending: number;
  /** 已有记录的。 */
  recorded: number;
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
  items: UnmanagedService[];
  /** 未能读到的根（权限等），供界面提示。 */
  warnings: string[];
}

/** 单项详情（比列表多：大小、同名项目提醒）。 */
export interface ItemDetail {
  item: UnmanagedService;
  /** `du -s` 等价物；**按需计算**（可能很慢，故不参与扫描）。 */
  sizeBytes: number | null;
  /**
   * 同名但路径不同的已登记项目（提醒"这个服务可能就是从那个项目来的"）。
   */
  nameClashProjects: Array<{ id: number; name: string; path: string | null }>;
}

/** 库里的一行（挂靠表记录）。 */
export interface ServiceRecord {
  id: number;
  path: string;
  note: string;
  startHint: string;
  projectId: number | null;
  createdAt: number;
  updatedAt: number;
}
