import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";

// ---------------------------------------------------------------------------
// HTTP / 路由
// ---------------------------------------------------------------------------

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  /** 解析后的 JSON 请求体（无体时为 undefined）。 */
  body: unknown;
  /** 共享的 SQLite 连接（供模块读写自己的领域数据）。 */
  db: DatabaseSync;
}

export interface ApiResult {
  status?: number;
  body: unknown;
}

export type Handler = (ctx: RequestContext) => Promise<ApiResult> | ApiResult;

export interface Route {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** 路径模板，支持 `:param` 段，例如 "/api/packages/info/:name"。 */
  path: string;
  handler: Handler;
}

// ---------------------------------------------------------------------------
// 主机（core 级，与具体子系统无关）
// ---------------------------------------------------------------------------

export interface DiskUsage {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
}

export interface HostStats {
  hostname: string;
  kernel: string;
  distro: { id: string; pretty: string };
  cpus: number;
  loadAvg: [number, number, number];
  mem: { total: number; free: number; used: number };
  uptimeSec: number;
  disk: DiskUsage;
}

// ---------------------------------------------------------------------------
// 模块（插件）
// ---------------------------------------------------------------------------

/** 首页概览的一项（由模块贡献）。 */
export interface SummaryItem {
  label: string;
  value: string | number;
  hint?: string;
}

/** 需要特权的动作声明（Phase 2 特权执行器据此做白名单派发与审计）。 */
export interface ActionSpec {
  /** 全局唯一的动作 id，形如 "packages.install"。 */
  id: string;
  /** 是否需要 root 权限。 */
  requiresRoot: boolean;
  description: string;
}

/**
 * 一个功能模块（插件）。
 *
 * 约定：
 * - `routes` 的路径一律以 `/api/<id>/` 为命名空间，避免模块间冲突；
 * - `summary` 可选，用于首页概览；
 * - `actions` 可选，声明写操作（Phase 2 由特权执行器实现）。
 */
export interface Module {
  id: string;
  title: string;
  description?: string;
  routes: readonly Route[];
  /**
   * 首页概览贡献。拿到请求的 `db`，可以结合**用户知识**（已登记项目、已确认结论…）
   * 把数字算准；纯系统事实型的模块忽略它即可。
   */
  summary?: (db: DatabaseSync) => Promise<SummaryItem[]>;
  actions?: readonly ActionSpec[];
}
