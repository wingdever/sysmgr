/** services 模块的类型（systemd 单元 / 定时器 / 启动耗时 / 日志）。 */

export type ServiceScope = "system" | "user";

/** `systemctl list-units --output=json` 的一行。 */
export interface UnitRow {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

/** `systemctl list-unit-files --output=json` 的一行。 */
export interface UnitFileRow {
  unit_file: string;
  state: string;
  preset: string | null;
}

/** 合并后的单元（列表项）。字段全部实时来自 systemctl，不落库。 */
export interface ServiceUnit {
  unit: string;
  scope: ServiceScope;
  /** 单元类型后缀（service/timer/socket/…）。 */
  type: string;
  load: string;
  active: string;
  sub: string;
  description: string;
  /**
   * 单元文件状态（enabled/disabled/static/masked/generated/transient…）；
   * `null` 表示没有单元文件（运行期瞬态单元）。
   */
  fileState: string | null;
  /** 瞬态单元（systemd-run / 会话作用域，没有单元文件）。 */
  transient: boolean;
  /** 处于 failed 状态。 */
  failed: boolean;
  /** active（running/exited/listening/plugged 等均算）。 */
  on: boolean;
}

export interface UnitCounts {
  total: number;
  failed: number;
  /** active 状态数。 */
  on: number;
  inactive: number;
  enabled: number;
  transient: number;
  services: number;
  timers: number;
}

/** `systemctl list-timers --output=json` 的一行（时间为微秒）。 */
export interface TimerRow {
  /** 下次触发（微秒时间戳）。 */
  next?: number;
  /** 上次触发（微秒时间戳）。 */
  last?: number;
  /** ⚠️ 实测与 `next` 相同（并非倒计时），不使用。 */
  left?: number;
  /** ⚠️ 含义不确定，不使用。 */
  passed?: number;
  unit: string;
  activates?: string;
}

export interface TimerEntry {
  unit: string;
  scope: ServiceScope;
  /** 被触发的单元（通常是对应的 .service）。 */
  activates: string | null;
  /** 下次触发（epoch 毫秒）；无计划为 null。 */
  nextMs: number | null;
  /** 上次触发（epoch 毫秒）。 */
  lastMs: number | null;
}

/** 单元详情：`systemctl show` 的原始属性 + 一组关键属性。 */
export interface UnitDetail {
  unit: string;
  scope: ServiceScope;
  /** 全部属性（同名多值以数组保留，如多行 ExecStart）。 */
  props: Record<string, string[]>;
  /** 关键属性的首个值（便于前端直接展示）。 */
  key: Record<string, string>;
}

export interface BootPhase {
  /** 阶段名（firmware/loader/kernel/userspace）。 */
  name: string;
  ms: number;
}

export interface BlameEntry {
  unit: string;
  ms: number;
}

export interface BootTiming {
  /** 各阶段耗时（firmware/loader/kernel/userspace）。 */
  phases: BootPhase[];
  /** 总耗时（毫秒）；解析不出为 null。 */
  totalMs: number | null;
  /** 抵达默认目标的耗时（毫秒），来自 "reached after … in userspace"。 */
  targetMs: number | null;
  /** systemd-analyze 的原始首行，便于核对。 */
  summary: string;
  /** blame 排行（已按耗时降序，模型层截断）。 */
  blame: BlameEntry[];
  /** systemd-analyze 不可用/失败时的说明。 */
  error: string | null;
}

export interface LogResult {
  unit: string | null;
  scope: ServiceScope;
  /** 请求的行数。 */
  lines: number;
  text: string;
  /** journalctl 失败时的说明（此时 text 通常为空）。 */
  error: string | null;
}

/** 写操作（经特权助手或直接执行）的结果。 */
export interface ActionOutcome {
  scope: ServiceScope;
  unit: string;
  verb: string;
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  /** 实际执行路径："direct"=本进程直接跑（user 范围，免 root）；"agent"=经特权助手。 */
  via: "direct" | "agent";
  /** 友好提示（超时、需要助手等）。 */
  note?: string;
}

/** 助手的可用性（用于前端决定是否启用系统级按钮）。 */
export interface AgentStatus {
  available: boolean;
  socket: string;
  hint: string;
}
