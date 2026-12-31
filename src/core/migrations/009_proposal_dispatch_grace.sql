-- 009_proposal_dispatch_grace.sql · 提议移交缓冲期与撤销
--
-- 设计见 docs/server-security.md：
--   * dispatch_at：已批准、待移交执行者的时间点（批准后经过缓冲期才派工）。
--   * 缓冲期内（executorRef 仍为空）用户可撤销批准（需设备签名），提议变 rejected。

ALTER TABLE proposal ADD COLUMN dispatch_at INTEGER;
ALTER TABLE proposal ADD COLUMN revoked_at INTEGER;
