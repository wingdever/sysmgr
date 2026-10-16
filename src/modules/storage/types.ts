// storage 模块的领域类型：磁盘 / 分区 / 挂载 / 目录占用。
//
// 全部来自**系统实时查询**（`lsblk` / `findmnt` / `du`），不落库、无表——
// 与 packages / ports / apps 同一条第一原则：系统状态实时查，只有用户知识才落库。
// 本模块目前没有任何"用户知识"，所以它连一张表都不需要。
//
// 详见 docs/storage.md。

/** 块设备树的一个节点（`disk` / `part` / `rom` / `crypt` / `lvm` …）。 */
export interface DiskNode {
  /** 设备绝对路径，如 `/dev/nvme0n1p2`。 */
  path: string;
  /** 内核名（不含 `/dev/`），如 `nvme0n1p2`。 */
  name: string;
  /** 类型：`disk` / `part` / `loop` / `rom` / `crypt` / `lvm` … */
  type: string;
  /** 父设备路径；顶层设备为 `null`。 */
  parent: string | null;
  sizeBytes: number;
  /** 文件系统类型；未格式化 / 未识别为 `null`。 */
  fsType: string | null;
  label: string | null;
  partLabel: string | null;
  uuid: string | null;
  /**
   * 挂载点列表（`lsblk` 的 `MOUNTPOINTS`，一个设备可挂多处）。
   * 空数组 = **没有挂载**；`[SWAP]` 是交换区（在用，但不是挂载点）。
   */
  mountpoints: string[];
  model: string | null;
  /** 传输方式：`nvme` / `sata` / `usb` … */
  transport: string | null;
  /** 机械盘为 true（SSD/NVMe 为 false）。 */
  rotational: boolean | null;
  removable: boolean | null;
  children: DiskNode[];
}

/** 磁盘与分区的汇总数字。 */
export interface DiskStats {
  disks: number;
  partitions: number;
  /** 未挂载的分区数（含其它操作系统的分区，**不做判断**）。 */
  unmountedCount: number;
  /** 未挂载分区的容量合计。 */
  unmountedBytes: number;
  /** 所有物理磁盘容量合计。 */
  totalDiskBytes: number;
}

export interface DisksResult {
  devices: DiskNode[];
  stats: DiskStats;
}

/** 一个挂载点。 */
export interface MountPoint {
  target: string;
  source: string;
  fsType: string;
  options: string;
  readOnly: boolean;
  /**
   * 伪文件系统（`proc` / `sysfs` / `tmpfs` / `cgroup2` …）：
   * 它们没有真实存储，界面默认折叠，以免淹没真正要看的两三个挂载点。
   */
  pseudo: boolean;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  /**
   * 与 `df` 一致的口径：`used / (used + 可用)` —— 把 ext4 的保留块排除在外。
   * ⚠️ **不能**用 `findmnt` 自带的 `USE%`：那个是 `used / size`，本机根分区会显示
   * 85% 而 `df` 显示 90%，差了整整 5 个百分点（见 docs/storage.md §4）。
   */
  usedPercent: number;
}

export interface MountsResult {
  items: MountPoint[];
  /** 真实文件系统个数（`!pseudo`）。 */
  real: number;
  pseudo: number;
}

/** 目录占用的一项（只统计**一层**，不递归展开）。 */
export interface UsageEntry {
  name: string;
  path: string;
  bytes: number;
  isDir: boolean;
}

export interface UsageResult {
  /** 被统计的目录（已解析为真实路径）。 */
  path: string;
  /** 该目录的总占用（`du` 的最后一行，含所有子目录）。 */
  totalBytes: number;
  /** 一层子项，按占用降序。 */
  entries: UsageEntry[];
  /** 子项超过 `limit` 被截断（仍按占用降序给出最大的那批）。 */
  truncated: boolean;
  /**
   * `du` 超时被中断，只有**已完成的那部分**目录被统计到。
   * 这是有意的：大目录（如整个家目录）本来就可能跑几十秒，
   * 给部分结果比给一个 500 有用得多。界面会显式提示。
   */
  partial: boolean;
  /** 给界面的说明（截断 / 超时 / 跨文件系统）。 */
  note?: string;
}
