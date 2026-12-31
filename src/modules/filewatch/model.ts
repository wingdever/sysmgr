import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../../core/config.ts";
import type { ChangeKind, FsChange, FsEntry, FsScan, ScanRootResult, WatchRoot } from "./types.ts";

const EXCLUDED_DIRS = new Set([".git", "node_modules", "__pycache__"]);
const HASHABLE_KINDS = new Set(["file"]);

export function defaultRoots(home = homedir()): Array<{ path: string; note: string }> {
  return [
    { path: join(home, ".ssh"), note: "用户 SSH 配置与公钥" },
    { path: join(home, ".config/systemd/user"), note: "用户级 systemd 单元" },
    { path: join(home, "Projects/agent/user"), note: "agent 用户配置与设备授权" },
    { path: "/etc/ssh", note: "系统 SSH 配置" },
    { path: "/etc/nginx", note: "nginx 站点与证书配置" },
    { path: "/etc/systemd/system", note: "系统级 systemd 单元" },
  ];
}

// ---------------------------------------------------------------------------
// 扫描与差分（纯函数优先，便于单测）
// ---------------------------------------------------------------------------

/** 把 lstat 结果归类。 */
function kindOf(isFile: boolean, isDir: boolean, isSymbolicLink: boolean): FsEntry["kind"] {
  if (isSymbolicLink) return "symlink";
  if (isDir) return "dir";
  if (isFile) return "file";
  return "other";
}

/** 扫描一个根目录下的文件元数据（不跟随符号链接、限制深度/条目数、小文件算哈希）。 */
export function scanRoot(
  rootPath: string,
  opts: { maxDepth?: number; maxEntries?: number; hashMaxBytes?: number } = {},
): { entries: FsEntry[]; note: string } {
  const maxDepth = opts.maxDepth ?? config.filewatchMaxDepth;
  const maxEntries = opts.maxEntries ?? config.filewatchMaxEntries;
  const hashMaxBytes = opts.hashMaxBytes ?? config.filewatchHashMaxBytes;
  const entries: FsEntry[] = [];
  let truncated = false;
  let unreadable = 0;

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || entries.length >= maxEntries) {
      if (entries.length >= maxEntries) truncated = true;
      return;
    }
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      unreadable += 1;
      return;
    }
    for (const name of names) {
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      const full = join(dir, name);
      let stats;
      try {
        stats = lstatSync(full);
      } catch {
        unreadable += 1;
        continue;
      }
      const kind = kindOf(stats.isFile(), stats.isDirectory(), stats.isSymbolicLink());
      if (kind === "dir" && EXCLUDED_DIRS.has(name)) continue;
      let hash: string | null = null;
      if (kind === "file" && HASHABLE_KINDS.has(kind) && stats.size <= hashMaxBytes) {
        try {
          hash = createHash("sha256").update(readFileSync(full)).digest("hex");
        } catch {
          unreadable += 1;
        }
      }
      entries.push({
        path: full,
        kind,
        size: stats.size,
        mtime: Math.round(stats.mtimeMs),
        mode: stats.mode & 0o7777,
        uid: stats.uid,
        gid: stats.gid,
        hash,
      });
      if (kind === "dir") walk(full, depth + 1);
    }
  };

  if (!existsSync(rootPath)) {
    return { entries, note: "根目录不存在" };
  }
  walk(rootPath, 0);
  const notes: string[] = [];
  if (truncated) notes.push(`条目数超过上限 ${maxEntries}，已截断`);
  if (unreadable > 0) notes.push(`${unreadable} 项不可读已跳过`);
  return { entries, note: notes.join("；") };
}

export interface RawChange {
  path: string;
  change: ChangeKind;
  detail: { fields?: string[] };
}

/** 对比前后两份快照，得出 added / removed / modified 变化列表。 */
export function diffSnapshots(prev: readonly FsEntry[], curr: readonly FsEntry[]): RawChange[] {
  const changes: RawChange[] = [];
  const prevByPath = new Map(prev.map((entry) => [entry.path, entry]));
  const currByPath = new Map(curr.map((entry) => [entry.path, entry]));
  for (const [path, now] of currByPath) {
    const before = prevByPath.get(path);
    if (!before) {
      changes.push({ path, change: "added", detail: { fields: [now.kind] } });
      continue;
    }
    const fields: string[] = [];
    if (before.kind !== now.kind) fields.push("kind");
    // 目录的 size/mtime 会随子项增删而变，不当作内容变化；只对普通文件比较
    if (before.size !== now.size && now.kind === "file") fields.push("size");
    if (before.mtime !== now.mtime && now.kind === "file") fields.push("mtime");
    if (before.mode !== now.mode) fields.push("mode");
    if (before.uid !== now.uid || before.gid !== now.gid) fields.push("owner");
    if (before.hash !== now.hash && (before.hash !== null || now.hash !== null)) fields.push("hash");
    if (fields.length > 0) changes.push({ path, change: "modified", detail: { fields } });
  }
  for (const path of prevByPath.keys()) {
    if (!currByPath.has(path)) changes.push({ path, change: "removed", detail: {} });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return changes;
}

// ---------------------------------------------------------------------------
// 存储
// ---------------------------------------------------------------------------

interface RootRow {
  id: number;
  path: string;
  note: string;
  created_at: number;
}

interface EntryRow {
  path: string;
  kind: string;
  size: number;
  mtime: number;
  mode: number;
  uid: number;
  gid: number;
  hash: string | null;
}

export function listRoots(db: DatabaseSync): WatchRoot[] {
  const rows = db.prepare("SELECT * FROM watch_root ORDER BY id ASC").all() as unknown as RootRow[];
  return rows.map((row) => ({ id: row.id, path: row.path, note: row.note, createdAt: row.created_at }));
}

/** 首次使用时把默认预设写入 watch_root（只写一次；之后完全由用户增删）。 */
export function ensureRoots(db: DatabaseSync, home = homedir(), now = Date.now()): void {
  const row = db.prepare("SELECT COUNT(*) AS n FROM watch_root").get() as { n: number } | undefined;
  if ((row?.n ?? 0) > 0) return;
  const insert = db.prepare("INSERT OR IGNORE INTO watch_root (path, note, created_at) VALUES (?, ?, ?)");
  for (const item of defaultRoots(home)) insert.run(item.path, item.note, now);
}

export function addRoot(db: DatabaseSync, path: string, note = "", now = Date.now()): WatchRoot | string {
  const normalized = path.trim().replace(/\/+$/, "");
  if (!normalized.startsWith("/") || normalized.length > 500 || normalized.includes("\0")) {
    return "路径必须是绝对路径";
  }
  try {
    db.prepare("INSERT INTO watch_root (path, note, created_at) VALUES (?, ?, ?)").run(
      normalized,
      note.trim().slice(0, 200),
      now,
    );
  } catch (error) {
    if (String((error as Error).message).includes("UNIQUE")) return "该路径已在监控列表中";
    throw error;
  }
  const row = db.prepare("SELECT * FROM watch_root WHERE path = ?").get(normalized) as unknown as RootRow;
  return { id: row.id, path: row.path, note: row.note, createdAt: row.created_at };
}

export function deleteRoot(db: DatabaseSync, id: number): boolean {
  const result = db.prepare("DELETE FROM watch_root WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

function readEntries(db: DatabaseSync, rootId: number): FsEntry[] {
  const rows = db
    .prepare("SELECT path, kind, size, mtime, mode, uid, gid, hash FROM fs_entry WHERE root_id = ?")
    .all(rootId) as unknown as EntryRow[];
  return rows.map((row) => ({
    path: row.path,
    kind: row.kind as FsEntry["kind"],
    size: row.size,
    mtime: row.mtime,
    mode: row.mode,
    uid: row.uid,
    gid: row.gid,
    hash: row.hash,
  }));
}

function replaceEntries(db: DatabaseSync, rootId: number, entries: readonly FsEntry[]): void {
  db.prepare("DELETE FROM fs_entry WHERE root_id = ?").run(rootId);
  const insert = db.prepare(
    "INSERT INTO fs_entry (root_id, path, kind, size, mtime, mode, uid, gid, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const entry of entries) {
    insert.run(rootId, entry.path, entry.kind, entry.size, entry.mtime, entry.mode, entry.uid, entry.gid, entry.hash);
  }
}

export interface ScanOptions {
  now?: number;
  home?: string;
  maxDepth?: number;
  maxEntries?: number;
  hashMaxBytes?: number;
}

/** 扫描所有监控根目录并落差分结果；首次扫描某根目录只做基线不产生变更。 */
export function scanAll(db: DatabaseSync, opts: ScanOptions = {}): ScanRootResult[] {
  const now = opts.now ?? Date.now();
  ensureRoots(db, opts.home ?? homedir(), now);
  const roots = listRoots(db);
  const results: ScanRootResult[] = [];
  for (const root of roots) {
    const started = Date.now();
    const prevScan = db.prepare("SELECT COUNT(*) AS n FROM fs_scan WHERE root_id = ?").get(root.id) as
      | { n: number }
      | undefined;
    const baseline = (prevScan?.n ?? 0) === 0;
    const prevEntries = readEntries(db, root.id);
    const { entries, note } = scanRoot(root.path, {
      maxDepth: opts.maxDepth,
      maxEntries: opts.maxEntries,
      hashMaxBytes: opts.hashMaxBytes,
    });
    const changes = baseline ? [] : diffSnapshots(prevEntries, entries);
    const scan = db
      .prepare(
        "INSERT INTO fs_scan (root_id, started_at, finished_at, entries, changes, baseline, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(root.id, started, Date.now(), entries.length, changes.length, baseline ? 1 : 0, note);
    const scanId = Number(scan.lastInsertRowid);
    if (changes.length > 0) {
      const insert = db.prepare(
        "INSERT INTO fs_change (root_id, scan_id, path, change, detail, detected_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const change of changes) {
        insert.run(root.id, scanId, change.path, change.change, JSON.stringify(change.detail), now);
      }
    }
    replaceEntries(db, root.id, entries);
    results.push({
      rootId: root.id,
      root: root.path,
      entries: entries.length,
      changes: changes.length,
      baseline,
      note,
    });
  }
  // 变更历史按保留期清理
  const cutoff = now - Math.max(1, config.filewatchRetentionHours) * 3600_000;
  db.prepare("DELETE FROM fs_change WHERE detected_at < ?").run(cutoff);
  return results;
}

export function listChanges(
  db: DatabaseSync,
  opts: { hours?: number; rootId?: number; limit?: number } = {},
  now = Date.now(),
): FsChange[] {
  const hours = Math.min(24 * 90, Math.max(1, Math.round(opts.hours ?? 24)));
  const limit = Math.min(1000, Math.max(1, Math.round(opts.limit ?? 200)));
  const since = now - hours * 3600_000;
  const rows = (
    opts.rootId
      ? db
          .prepare(
            `SELECT c.id, c.root_id, r.path AS root_path, c.scan_id, c.path, c.change, c.detail, c.detected_at
               FROM fs_change c LEFT JOIN watch_root r ON r.id = c.root_id
              WHERE c.detected_at >= ? AND c.root_id = ?
              ORDER BY c.id DESC LIMIT ?`,
          )
          .all(since, opts.rootId, limit)
      : db
          .prepare(
            `SELECT c.id, c.root_id, r.path AS root_path, c.scan_id, c.path, c.change, c.detail, c.detected_at
               FROM fs_change c LEFT JOIN watch_root r ON r.id = c.root_id
              WHERE c.detected_at >= ?
              ORDER BY c.id DESC LIMIT ?`,
          )
          .all(since, limit)
  ) as unknown as Array<{
    id: number;
    root_id: number | null;
    root_path: string | null;
    scan_id: number | null;
    path: string;
    change: ChangeKind;
    detail: string;
    detected_at: number;
  }>;
  return rows.map((row) => {
    let detail: { fields?: string[] } = {};
    try {
      detail = JSON.parse(row.detail) as { fields?: string[] };
    } catch {
      detail = {};
    }
    return {
      id: row.id,
      rootId: row.root_id,
      rootPath: row.root_path,
      scanId: row.scan_id,
      path: row.path,
      change: row.change,
      detail,
      detectedAt: row.detected_at,
    };
  });
}

/** 最近一次扫描状态（每个根目录一条）。 */
export function scanStatus(db: DatabaseSync): Array<{ root: WatchRoot; lastScan: FsScan | null }> {
  const roots = listRoots(db);
  const stmt = db.prepare("SELECT * FROM fs_scan WHERE root_id = ? ORDER BY id DESC LIMIT 1");
  return roots.map((root) => {
    const row = stmt.get(root.id) as
      | {
          id: number;
          root_id: number;
          started_at: number;
          finished_at: number;
          entries: number;
          changes: number;
          baseline: number;
          note: string;
        }
      | undefined;
    return {
      root,
      lastScan: row
        ? {
            id: row.id,
            rootId: row.root_id,
            startedAt: row.started_at,
            finishedAt: row.finished_at,
            entries: row.entries,
            changes: row.changes,
            baseline: row.baseline === 1,
            note: row.note,
          }
        : null,
    };
  });
}
