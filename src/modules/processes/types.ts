// processes 模块的领域类型：本机进程快照。
//
// 全部来自**系统实时事实**（`/proc` + `/etc/passwd`），不落库、无表——
// 与 ports / storage 同一条第一原则：系统状态实时查，只有用户知识才落库。
// 进程是**短命**的（每刷新一次就是另一批 pid），所以连"给进程加备注"都不该做，
// 本模块因此**一张表都不需要**。
//
// ⚠️ **只读观察**：只看，不结束、不暂停、不发信号。真正的进程控制属于写操作
// （`ports.kill` 至今仍只是声明，见 docs/api.md）。
//
// 详见 docs/processes.md。

/** 进程状态字母（`/proc/<pid>/stat` 第 3 字段）的含义。 */
export type ProcessState = "R" | "S" | "D" | "Z" | "T" | "t" | "I" | "X" | "x" | "K" | "W" | "P";

/**
 * `/proc/<pid>/stat` 里本模块用到的那几个字段（时间单位是 **jiffies**，
 * 需除以时钟频率才是秒 —— 见 model.ts 的 parseStat / clockTick）。
 */
export interface ParsedStat {
  pid: number;
  name: string;
  state: string;
  ppid: number;
  /** CPU 时间：用户态 + 内核态（jiffies）。 */
  utimeTicks: number;
  stimeTicks: number;
  threads: number;
  /** 进程启动以来经过的 jiffies（自开机计）。 */
  startTicks: number;
}

/** `/proc/<pid>/status` 里本模块用到的字段（内存已换算成字节）。 */
export interface ParsedStatus {
  name: string | null;
  uid: number | null;
  rssBytes: number | null;
  vszBytes: number | null;
  threads: number | null;
}

/** 一个进程的观测快照。 */
export interface ProcessInfo {
  pid: number;
  /** 父进程 pid；0 = 内核线程 / init 的父。 */
  ppid: number;
  /** 可执行文件名（`/proc/<pid>/stat` 的 comm，内核给的，≤ 15 字符）。 */
  name: string;
  uid: number;
  /** 属主用户名；`/etc/passwd` 里查不到时 `null`。 */
  user: string | null;
  state: string;
  /** 状态的中文说明。 */
  stateLabel: string;
  /**
   * CPU 占用（**进程生命周期平均**，与 `ps aux` 的 `%CPU` 默认口径一致）。
   * 需要两段采样才能得到"瞬时值"；单次读取只能给平均，因此**如实标注**。
   */
  cpuPercent: number;
  /** RSS 占物理内存的百分比。 */
  memPercent: number;
  /** 常驻内存（RSS）。 */
  rssBytes: number;
  /** 虚拟内存大小（VSZ）。 */
  vszBytes: number;
  threads: number;
  /** 启动时刻（epoch 毫秒，由 uptime 与 starttime 反推）。 */
  startedAtMs: number;
  /** 已运行秒数。 */
  elapsedSec: number;
  /**
   * 已知特殊进程的说明（目前只有 PID 1 `systemd`、PID 2 `kthreadd`）；
   * 其它进程为 `null`。**同时校验 pid 与 comm**，pid 对不上就不作声张
   * （例如容器里 PID 1 不是 systemd 时，绝不硬套这段说明）。
   */
  desc: string | null;
  /** 可执行文件绝对路径（`/proc/<pid>/exe`）；内核线程 / 无权限为 `null`。 */
  exe: string | null;
  /** 工作目录（`/proc/<pid>/cwd`）；无权限为 `null`。 */
  cwd: string | null;
  /** 完整命令行（NUL 已替换为空格）；内核线程为空串。 */
  cmdline: string;
  /** 界面展示用的命令：`cmdline` 优先，内核线程退化成 `[name]`。 */
  command: string;
  /** 内核线程（无 cmdline 且非僵尸）。 */
  kernelThread: boolean;
}

/** 全机进程的汇总数字。 */
export interface ProcessesStats {
  total: number;
  /** `state === "R"`。 */
  running: number;
  /** `state === "S"`。 */
  sleeping: number;
  /** `state === "Z"`（僵尸：已退出但父进程还没回收）。 */
  zombie: number;
  /** `state === "D"`（不可中断睡眠，通常在等 IO）。 */
  uninterruptible: number;
  kernelThreads: number;
  /** 不同 uid 的个数。 */
  users: number;
}

/** 排行项（吃最多 CPU / 内存的进程）。 */
export interface RankedProcess {
  pid: number;
  name: string;
  command: string;
  value: number;
}

export interface ProcessesResult {
  host: {
    cpus: number;
    loadAvg: [number, number, number];
    memTotalBytes: number;
    uptimeSec: number;
    /** sysmgr 自己所在用户的 uid（供"只看我的进程"筛选）。 */
    selfUid: number;
    selfUser: string | null;
    /** 本次快照的时间（epoch 毫秒）。 */
    sampledAtMs: number;
  };
  stats: ProcessesStats;
  /** 吃最多 CPU 的进程（按生命周期平均 CPU%）。 */
  topCpu: RankedProcess | null;
  /** 吃最多内存的进程（按 RSS）。 */
  topMem: RankedProcess | null;
  items: ProcessInfo[];
}

/** 父子链上的一项（详情页的"祖先 / 子进程"列表用）。 */
export interface RelatedProcess {
  pid: number;
  name: string;
  command: string;
  /** 与目标进程的关系：`parent` 祖先链、`child` 直接子进程。 */
  relation: "parent" | "child";
}

export interface ProcessDetail {
  item: ProcessInfo;
  /** 该进程正在监听的端口（来自 `ss`，可能为空）。 */
  ports: Array<{ port: number; protocol: string; scope: string | null }>;
  /** 祖先链：从直接父进程一路到 init（pid 1）。 */
  ancestry: RelatedProcess[];
  /** 直接子进程。 */
  children: RelatedProcess[];
}
