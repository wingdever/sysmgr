-- 012_filewatch.sql · 文件系统变更时间线（watch_root / fs_entry / fs_change / fs_scan）
--
-- 设计见 docs/server-security.md：
--   * watch_root：用户选择监控的根目录（首次使用写入默认预设）。
--   * fs_entry：每个根目录当前的文件元数据快照（path/kind/size/mtime/mode/uid/gid/hash），
--     用于与下一次扫描做差分；不存文件内容。
--   * fs_change：检测到的变化事件（added / removed / modified + 变更字段明细）。
--   * fs_scan：每次扫描的结果摘要（用于基线与状态显示）。

CREATE TABLE watch_root (
  id         INTEGER PRIMARY KEY,
  path       TEXT    NOT NULL UNIQUE,
  note       TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE fs_entry (
  root_id INTEGER NOT NULL REFERENCES watch_root(id) ON DELETE CASCADE,
  path    TEXT    NOT NULL,
  kind    TEXT    NOT NULL,
  size    INTEGER NOT NULL DEFAULT 0,
  mtime   INTEGER NOT NULL DEFAULT 0,
  mode    INTEGER NOT NULL DEFAULT 0,
  uid     INTEGER NOT NULL DEFAULT 0,
  gid     INTEGER NOT NULL DEFAULT 0,
  hash    TEXT,
  PRIMARY KEY (root_id, path)
) STRICT, WITHOUT ROWID;

CREATE TABLE fs_change (
  id          INTEGER PRIMARY KEY,
  root_id     INTEGER REFERENCES watch_root(id) ON DELETE SET NULL,
  scan_id     INTEGER,
  path        TEXT    NOT NULL,
  change      TEXT    NOT NULL CHECK (change IN ('added', 'removed', 'modified')),
  detail      TEXT    NOT NULL DEFAULT '{}',
  detected_at INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_fs_change_time ON fs_change(detected_at);
CREATE INDEX idx_fs_change_root ON fs_change(root_id, detected_at);

CREATE TABLE fs_scan (
  id          INTEGER PRIMARY KEY,
  root_id     INTEGER REFERENCES watch_root(id) ON DELETE CASCADE,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  entries     INTEGER NOT NULL DEFAULT 0,
  changes     INTEGER NOT NULL DEFAULT 0,
  baseline    INTEGER NOT NULL DEFAULT 0,
  note        TEXT    NOT NULL DEFAULT ''
) STRICT;
