-- 011_traffic_history.sql · 网络流量历史采样（用于发现异常）
--
-- 设计见 docs/server-security.md：
--   * traffic_sample：按固定间隔记录每个网络接口的累计字节与差分速率（bps）。
--   * 这是可重建的观测历史（不是用户知识），按保留期滚动清理。
--   * 抓包文件与元数据存在文件系统（~/.local/share/sysmgr/captures/），不入库。

CREATE TABLE traffic_sample (
  id         INTEGER PRIMARY KEY,
  sampled_at INTEGER NOT NULL,
  interface  TEXT    NOT NULL,
  rx_bytes   INTEGER NOT NULL,
  tx_bytes   INTEGER NOT NULL,
  rx_rate_bps INTEGER NOT NULL DEFAULT 0,
  tx_rate_bps INTEGER NOT NULL DEFAULT 0,
  operstate  TEXT    NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX idx_traffic_sample_iface_time ON traffic_sample(interface, sampled_at);
CREATE INDEX idx_traffic_sample_time ON traffic_sample(sampled_at);
