import { realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { run } from "../../core/exec.ts";
import { rootFsUsage } from "../../core/host.ts";
import { humanBytes } from "../../core/format.ts";
import type {
  DiskNode,
  DiskStats,
  DisksResult,
  MountPoint,
  MountsResult,
  UsageEntry,
  UsageResult,
} from "./types.ts";

// ---------------------------------------------------------------------------
// storage 模块：磁盘 / 分区 / 挂载 / 目录占用（只读）。
//
// 与 packages / ports / apps 同一条第一原则：**系统状态实时查**。
// 本模块连一张表都不需要 —— 它回答的每个问题（哪块盘没挂载、还剩多少、
// 谁在吃盘）系统自己就知道，且随时会变。
//
// 三条外部命令，各有分工：
//   lsblk   → 块设备树（**未挂载的分区也在**，这是本模块存在的头号理由）
//   findmnt → 挂载点（含用量）
//   du      → 目录占用（**按需**，慢，见下方 §du）
//
// 纯函数（parseLsblk / parseFindmnt / parseDuOutput / buildUsage / diskStats /
// usedPercent）都可单测；其余是实时取证。
// 详见 docs/storage.md。
// ---------------------------------------------------------------------------

/**
 * 二进制路径。
 *
 * **刻意放在模块内读环境变量，而不是加进 `core/config.ts`** ——
 * 这样"新增一个模块只需改 `src/app.ts`"这条架构不变量仍然成立。
 * 代价是配置入口不统一；如果将来有第二个模块也想自带外部命令，
 * 那时再把它们一起收进 core（见 docs/storage.md §7）。
 */
export function lsblkBin(): string {
  return process.env.SYSMGR_LSBLK ?? "/usr/bin/lsblk";
}
export function findmntBin(): string {
  return process.env.SYSMGR_FINDMNT ?? "/usr/bin/findmnt";
}
export function duBin(): string {
  return process.env.SYSMGR_DU ?? "/usr/bin/du";
}

const LSBLK_ARGS = [
  "--json",
  "-b",
  "-o",
  "NAME,KNAME,TYPE,SIZE,FSTYPE,LABEL,UUID,PARTLABEL,MOUNTPOINTS,MODEL,TRAN,ROTA,RM",
] as const;

const FINDMNT_ARGS = [
  "--json",
  "--bytes",
  "-o",
  "TARGET,SOURCE,FSTYPE,OPTIONS,SIZE,USED,AVAIL",
] as const;

/** du 的固定参数（见 docs/storage.md §6）。 */
const DU_ARGS_PREFIX = ["-a", "-x", "-0", "--max-depth=1", "-B1", "--"] as const;

/** 一次 du 的硬上限：超时就返回**已完成**的部分，而不是干等。 */
export const DU_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// lsblk
// ---------------------------------------------------------------------------

interface RawLsblk {
  name?: unknown;
  kname?: unknown;
  type?: unknown;
  size?: unknown;
  fstype?: unknown;
  label?: unknown;
  partlabel?: unknown;
  uuid?: unknown;
  mountpoints?: unknown;
  mountpoint?: unknown;
  model?: unknown;
  tran?: unknown;
  rota?: unknown;
  rm?: unknown;
  children?: unknown;
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function numberOr0(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function mountPointsOf(raw: RawLsblk): string[] {
  const list = Array.isArray(raw.mountpoints) ? raw.mountpoints : [];
  const points = list.filter((v): v is string => typeof v === "string" && v !== "");
  if (points.length === 0) {
    // 老版本 lsblk 用单数的 `mountpoint`；两者都读，避免版本差异造成"全都未挂载"的假象。
    const single = textOrNull(raw.mountpoint);
    if (single) points.push(single);
  }
  return points;
}

/** 解析 `lsblk --json`（纯函数）。解析不了就返回空数组，绝不抛。 */
export function parseLsblk(text: string): DiskNode[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const raw = (parsed as { blockdevices?: unknown }).blockdevices;
  if (!Array.isArray(raw)) return [];
  const nodes: DiskNode[] = [];
  for (const item of raw) {
    const node = toDiskNode(item, null);
    if (node) nodes.push(node);
  }
  return nodes;
}

function toDiskNode(raw: unknown, parent: string | null): DiskNode | null {
  if (typeof raw !== "object" || raw === null) return null;
  const node = raw as RawLsblk;
  const name = textOrNull(node.name) ?? textOrNull(node.kname);
  if (!name) return null;
  const path = `/dev/${name}`;
  const childrenRaw = Array.isArray(node.children) ? node.children : [];
  const children: DiskNode[] = [];
  for (const child of childrenRaw) {
    const parsed = toDiskNode(child, path);
    if (parsed) children.push(parsed);
  }
  return {
    path,
    name,
    type: textOrNull(node.type) ?? "unknown",
    parent,
    sizeBytes: numberOr0(node.size),
    fsType: textOrNull(node.fstype),
    label: textOrNull(node.label),
    partLabel: textOrNull(node.partlabel),
    uuid: textOrNull(node.uuid),
    mountpoints: mountPointsOf(node),
    model: textOrNull(node.model),
    transport: textOrNull(node.tran),
    rotational: boolOrNull(node.rota),
    removable: boolOrNull(node.rm),
    children,
  };
}

/** 把设备树摊平（深度优先，保持 lsblk 的顺序）。 */
export function flattenDisks(nodes: readonly DiskNode[]): DiskNode[] {
  const out: DiskNode[] = [];
  const walk = (list: readonly DiskNode[]): void => {
    for (const node of list) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * 一个节点算不算"**未挂载的存储空间**"。
 *
 * - 分区（`part`）：挂载点为空即算 —— 不管是空着的 ext4，还是别的操作系统的
 *   ntfs/Windows 分区。**这里不做任何判断**，如实上报（见 docs/storage.md §5）。
 * - 整盘（`disk`）：只有**没有分区**时才算 —— 有分区的盘，空间归它的分区。
 * - `loop`（镜像挂载）、`rom`（光驱）一律不算。
 */
export function isUnmountedSpace(node: DiskNode): boolean {
  if (node.type === "part") return node.mountpoints.length === 0;
  if (node.type === "disk") return node.children.length === 0 && node.mountpoints.length === 0;
  return false;
}

export function diskStats(nodes: readonly DiskNode[]): DiskStats {
  const all = flattenDisks(nodes);
  const unmounted = all.filter(isUnmountedSpace);
  return {
    disks: all.filter((node) => node.type === "disk").length,
    partitions: all.filter((node) => node.type === "part").length,
    unmountedCount: unmounted.length,
    unmountedBytes: unmounted.reduce((sum, node) => sum + node.sizeBytes, 0),
    totalDiskBytes: all
      .filter((node) => node.type === "disk")
      .reduce((sum, node) => sum + node.sizeBytes, 0),
  };
}

export async function listDisks(): Promise<DisksResult> {
  const result = await run(lsblkBin(), LSBLK_ARGS, { timeoutMs: 10_000 });
  const devices = parseLsblk(result.stdout);
  if (devices.length === 0 && !result.ok) {
    throw new Error(`lsblk 执行失败：${result.stderr.trim() || `退出码 ${result.code}`}`);
  }
  return { devices, stats: diskStats(devices) };
}

// ---------------------------------------------------------------------------
// findmnt
// ---------------------------------------------------------------------------

/**
 * 伪文件系统：没有真实存储，界面默认折叠。
 * 只列**确定**是伪的；拿不准的一律当真（宁可多显示一行，不可漏掉一块盘）。
 */
const PSEUDO_FS = new Set([
  "autofs",
  "binder",
  "binderfs",
  "binfmt_misc",
  "bpf",
  "cgroup",
  "cgroup2",
  "configfs",
  "debugfs",
  "devpts",
  "devtmpfs",
  "efivarfs",
  "fusectl",
  "fuse.gvfsd-fuse",
  "fuse.portal",
  "hugetlbfs",
  "mqueue",
  "nsfs",
  "proc",
  "pstore",
  "ramfs",
  "rpc_pipefs",
  "securityfs",
  "selinuxfs",
  "sysfs",
  "tmpfs",
  "tracefs",
]);

/**
 * 使用率：与 `df` 一致的口径 —— `used / (used + 可用)`，把 ext4 保留块排除在外。
 *
 * ⚠️ **不要**用 `findmnt` 自带的 `USE%`（那是 `used / size`）：本机根分区
 * 前者 90%、后者 85%，差 5 个百分点，够让人误判"还有余量"。
 * core 的 `rootFsUsage()`（主机概览用的那个）也是这个口径，两处必须一致。
 */
export function usedPercent(usedBytes: number, freeBytes: number): number {
  const denom = usedBytes + freeBytes;
  return denom > 0 ? (usedBytes / denom) * 100 : 0;
}

/** 解析 `findmnt --json`（纯函数）。会递归展开 `children` 并展开成平表。 */
export function parseFindmnt(text: string): MountPoint[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const raw = (parsed as { filesystems?: unknown }).filesystems;
  if (!Array.isArray(raw)) return [];

  const items: MountPoint[] = [];
  const walk = (list: readonly unknown[]): void => {
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const node = item as Record<string, unknown>;
      const target = textOrNull(node.target);
      if (target) items.push(toMountPoint(node, target));
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(raw);
  items.sort((a, b) => a.target.localeCompare(b.target));
  return items;
}

function toMountPoint(node: Record<string, unknown>, target: string): MountPoint {
  const usedBytes = numberOr0(node.used);
  const freeBytes = numberOr0(node.avail);
  const options = textOrNull(node.options) ?? "";
  const fsType = textOrNull(node.fstype) ?? "unknown";
  return {
    target,
    source: textOrNull(node.source) ?? "",
    fsType,
    options,
    readOnly: options.split(",").includes("ro"),
    pseudo: PSEUDO_FS.has(fsType),
    totalBytes: numberOr0(node.size),
    usedBytes,
    freeBytes,
    usedPercent: usedPercent(usedBytes, freeBytes),
  };
}

export async function listMounts(): Promise<MountsResult> {
  const result = await run(findmntBin(), FINDMNT_ARGS, { timeoutMs: 10_000 });
  const items = parseFindmnt(result.stdout);
  if (items.length === 0 && !result.ok) {
    throw new Error(`findmnt 执行失败：${result.stderr.trim() || `退出码 ${result.code}`}`);
  }
  const real = items.filter((item) => !item.pseudo).length;
  return { items, real, pseudo: items.length - real };
}

// ---------------------------------------------------------------------------
// du（按需，慢）
// ---------------------------------------------------------------------------

/** `du -a -x -0 --max-depth=1 -B1` 的一行。 */
export interface DuRecord {
  bytes: number;
  path: string;
}

/** 解析 du 的 NUL 分隔输出（纯函数）。格式：`<字节>\t<路径>\0`。 */
export function parseDuOutput(text: string): DuRecord[] {
  const out: DuRecord[] = [];
  for (const chunk of text.split("\0")) {
    const line = chunk.replace(/^[\r\n]+|[\r\n]+$/g, "");
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const bytes = Number(line.slice(0, tab));
    if (!Number.isFinite(bytes)) continue;
    out.push({ bytes, path: line.slice(tab + 1) });
  }
  return out;
}

export interface BuildUsageOptions {
  records: readonly DuRecord[];
  /** 被统计的目录（`du` 输出的最后一行就是它自己的合计）。 */
  base: string;
  limit: number;
  isDir: (path: string) => boolean;
}

/** 组装一层占用（纯函数）：找合计、按占用降序、截断。 */
export function buildUsage({
  records,
  base,
  limit,
  isDir,
}: BuildUsageOptions): { totalBytes: number; entries: UsageEntry[]; truncated: boolean } {
  let totalBytes = 0;
  const children: DuRecord[] = [];
  for (const record of records) {
    if (record.path === base) totalBytes = record.bytes;
    else children.push(record);
  }
  // 超时中断时最后那行合计可能还没写出来。`-a -d1` 的子项是**互不重叠**的，
  // 所以直接相加就是合计（不是估算）——这比返回 0 有用得多。
  if (totalBytes === 0 && children.length > 0) {
    totalBytes = children.reduce((sum, record) => sum + record.bytes, 0);
  }

  const sorted = [...children].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const entries: UsageEntry[] = sorted.slice(0, limit).map((record) => ({
    name: basename(record.path),
    path: record.path,
    bytes: record.bytes,
    isDir: isDir(record.path),
  }));
  return { totalBytes, entries, truncated: sorted.length > entries.length };
}

/** 同一个时刻只允许一次 du（大目录一次几十秒，忌讳并发叠上来）。 */
export class DuBusyError extends Error {
  constructor() {
    super("已经有一次目录统计在跑，请等它结束");
    this.name = "DuBusyError";
  }
}

let duBusy = false;

/** 是否正有一次 du 在跑（界面/测试用）。 */
export function duInFlight(): boolean {
  return duBusy;
}

/**
 * 统计某个目录的**一层**占用（按需调用；`du` 可能跑几十秒）。
 *
 * - `-x`：**不跨文件系统** —— 统计 `/` 时不会掉进挂载在下面的 `/boot/EFI`；
 * - `-a -d1`：一层之内的**文件和子目录都给**（只给目录会漏掉"目录里有个大文件"）；
 * - `-0`：NUL 分隔，路径里有空格/换行也不会被切错；
 * - `-B1`：字节为单位，不依赖人类可读的换算；
 * - `--`：后面那个参数一律当路径，杜绝"以 `-` 开头的路径被当成选项"。
 *
 * 超时不是失败：`du` 边跑边输出，超时被杀时**已完成的部分**照样有用，
 * 所以要拿 `partial` 标记如实上报，而不是丢掉。
 */
export async function usageFor(path: string, limit: number): Promise<UsageResult> {
  if (duBusy) throw new DuBusyError();
  duBusy = true;
  try {
    let base: string;
    try {
      base = realpathSync(path);
    } catch {
      throw new Error(`路径无法解析：${path}`);
    }
    if (!statSync(base).isDirectory()) throw new Error("只能统计目录");

    const result = await run(duBin(), [...DU_ARGS_PREFIX, base], {
      timeoutMs: DU_TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
    });
    const partial = !result.ok;
    const built = buildUsage({
      records: parseDuOutput(result.stdout),
      base,
      limit,
      isDir: (candidate) => {
        try {
          return statSync(candidate).isDirectory();
        } catch {
          return false;
        }
      },
    });

    const notes: string[] = [];
    if (partial) {
      notes.push(
        `du 在 ${Math.round(DU_TIMEOUT_MS / 1000)}s 内没跑完（目录很大），下面是**已完成**的部分`,
      );
    }
    if (built.truncated) notes.push(`只列出占用最大的 ${limit} 项`);
    notes.push("不跨文件系统：挂载在下面的其它分区不计入");

    return {
      path: base,
      totalBytes: built.totalBytes,
      entries: built.entries,
      truncated: built.truncated,
      partial,
      note: notes.join("；"),
    };
  } finally {
    duBusy = false;
  }
}

// ---------------------------------------------------------------------------
// 首页概览
// ---------------------------------------------------------------------------

/** 概览卡片：根分区用量 + 未挂载分区的规模（后者是本模块最想让人看见的一件事）。 */
export async function summaryItems(): Promise<
  Array<{ label: string; value: string | number; hint?: string }>
> {
  const disk = rootFsUsage();
  const { stats } = await listDisks();
  return [
    {
      label: "根分区",
      value: `${disk.usedPercent.toFixed(1)}%`,
      hint: `${humanBytes(disk.usedBytes)} / ${humanBytes(disk.totalBytes)} · 可用 ${humanBytes(disk.freeBytes)}`,
    },
    {
      label: "未挂载分区",
      value: stats.unmountedCount,
      hint: `合计 ${humanBytes(stats.unmountedBytes)}`,
    },
  ];
}
