/** filewatch 模块的领域类型。 */

export interface WatchRoot {
  id: number;
  path: string;
  note: string;
  createdAt: number;
}

export interface FsEntry {
  path: string;
  kind: "file" | "dir" | "symlink" | "other";
  size: number;
  mtime: number;
  mode: number;
  uid: number;
  gid: number;
  /** 小文件内容 SHA-256（超出哈希上限或不可读时为 null）。 */
  hash: string | null;
}

export type ChangeKind = "added" | "removed" | "modified";

export interface FsChange {
  id: number;
  rootId: number | null;
  rootPath: string | null;
  scanId: number | null;
  path: string;
  change: ChangeKind;
  /** modified 时记录变化字段（kind/size/mtime/mode/owner/hash）。 */
  detail: { fields?: string[] };
  detectedAt: number;
}

export interface FsScan {
  id: number;
  rootId: number | null;
  startedAt: number;
  finishedAt: number;
  entries: number;
  changes: number;
  baseline: boolean;
  note: string;
}

export interface ScanRootResult {
  rootId: number;
  root: string;
  entries: number;
  changes: number;
  baseline: boolean;
  note: string;
}
