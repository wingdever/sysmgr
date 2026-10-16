/** ports 模块的领域类型。 */

/** 绑定范围：loopback=仅本机；any=通配(0.0.0.0/::)；other=具体地址/多播等。 */
export type PortScope = "loopback" | "any" | "other";

export interface PortProcess {
  /** 进程名（来自 ss）。 */
  name: string;
  pid: number;
  fd: number;
  /** 进程属主用户名（来自 /proc/<pid>/status 的 Uid 映射）。 */
  user?: string;
  /** 进程工作目录（能揭示"属于哪个项目"）；非本人进程可能无权读取。 */
  cwd?: string;
  /** 可执行文件绝对路径（`/proc/<pid>/exe`）；apps 模块用它把端口归到应用。 */
  exe?: string;
  /** 完整命令行（NUL 已替换为空格）。 */
  cmdline?: string;
}

export interface PortEntry {
  protocol: string;
  state: string;
  /** 本地地址的 host 部分（如 127.0.0.1 / 0.0.0.0 / [::]）。 */
  address: string;
  port: number;
  peer: string;
  scope: PortScope;
  processes: PortProcess[];
}

// ---------------------------------------------------------------------------
// 端口登记（持久化）：把"这个端口服务于什么功能"落库
// ---------------------------------------------------------------------------

/** 协议：tcp / udp / both（both 表示该编号的 TCP 与 UDP 都归同一用途）。 */
export type PortProtocol = "tcp" | "udp" | "both";

/** 一条端口登记（port_claim 表的一行）。 */
export interface PortClaim {
  id: number;
  port: number;
  protocol: string;
  /** 用途短名：这个端口服务于什么功能。 */
  purpose: string;
  /** 补充说明。 */
  description: string;
  /** 归属项目（可空）。 */
  projectId: number | null;
  /** systemd 单元（可空）。 */
  unit: string | null;
  /** 结论来源：manual（手填）| suggested（采纳建议）。 */
  source: string;
  createdAt: number;
  updatedAt: number;
}

/** 写法：upsert 的输入。 */
export interface ClaimInput {
  port: number;
  protocol: PortProtocol;
  purpose: string;
  description?: string;
  projectId?: number | null;
  unit?: string | null;
  source?: string;
}

/** 常见端口（known_port 查找表的一行）。 */
export interface KnownPort {
  port: number;
  protocol: string;
  name: string;
  description: string;
}

/**
 * 对账状态：
 * - matched   已登记且正在监听
 * - unclaimed 正在监听但未登记（待探索清单）
 * - idle      已登记但未监听（本该在跑却没跑）
 */
export type PortStatus = "matched" | "unclaimed" | "idle";

/** 由实时证据推断出的"候选用途"（不落库）。 */
export interface Suggestion {
  purpose: string;
  description: string;
  source: "project" | "known-port" | "process" | "none";
  projectId: number | null;
  projectName: string | null;
  projectPath: string | null;
  unit: string | null;
}

/** 对账表的一行：实时证据 + 已登记结论 + 推断建议。 */
export interface RegistryEntry {
  protocol: string;
  port: number;
  address: string | null;
  scope: PortScope | null;
  state: string | null;
  processes: PortProcess[];
  claim: PortClaim | null;
  suggestion: Suggestion | null;
  status: PortStatus;
}
