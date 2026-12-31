/** resources 模块的领域类型：应用资源热点与审计文档。 */

export interface AppProcessRef {
  pid: number;
  name: string;
  command: string;
  rssBytes: number;
  cpuPercent: number;
  user: string | null;
}

export interface UnitMeta {
  unit: string;
  scope: "user" | "system";
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  unitFileState: string;
  fragmentPath: string;
}

export interface ResourceApp {
  /** 聚合键：systemd 单元名，或 `proc:<进程名>`。 */
  key: string;
  label: string;
  kind: "unit" | "process";
  unit: string | null;
  scope: "user" | "system" | null;
  rssBytes: number;
  cpuPercent: number;
  /** RSS 占物理内存百分比。 */
  memPercent: number;
  processCount: number;
  users: string[];
  oldestStartedAt: number | null;
  topProcess: AppProcessRef | null;
  ports: string[];
  unitMeta: UnitMeta | null;
  /** 依据阈值判定的热点原因：mem / cpu。 */
  heavyReasons: string[];
}

export interface HeavySnapshot {
  sampledAt: number;
  windowMs: number;
  totalMemBytes: number;
  thresholds: { memMb: number; cpuPct: number };
  /** 所有聚合后的应用（按内存降序，最多 30 个）。 */
  apps: ResourceApp[];
  /** 达到阈值的「活跃量大 / 资源占用多」应用。 */
  heavy: ResourceApp[];
}

export interface ResourceAudit {
  id: number;
  createdAt: number;
  assignmentId: string | null;
  docPath: string;
  focus: ResourceApp[];
  status: "dispatched" | "ready" | "failed";
  note: string;
  docSizeBytes: number;
  docUpdatedAt: number | null;
  docExists: boolean;
}
