-- 013_memory_history.sql · 内存使用历史（用于发现泄漏/内存压力）
--
-- 由 memory 模块按固定间隔采样 /proc/meminfo（字节）与 /proc/pressure/memory，
-- 按保留期滚动清理；只存数值，不存进程明细。

CREATE TABLE memory_sample (
  id             INTEGER PRIMARY KEY,
  sampled_at     INTEGER NOT NULL,
  total          INTEGER NOT NULL,
  available      INTEGER NOT NULL,
  free           INTEGER NOT NULL,
  buffers        INTEGER NOT NULL,
  cached         INTEGER NOT NULL,
  swap_total     INTEGER NOT NULL,
  swap_free      INTEGER NOT NULL,
  psi_some10     REAL,
  psi_some60     REAL,
  psi_full10     REAL,
  used_percent   REAL NOT NULL
) STRICT;

CREATE INDEX idx_memory_sample_time ON memory_sample(sampled_at);
