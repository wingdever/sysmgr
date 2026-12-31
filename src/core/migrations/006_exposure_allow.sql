-- 006_exposure_allow.sql · 放行登记：用户有意允许的暴露面（用户知识）
--
-- 设计见 docs/server-security.md：
--   * 系统实时事实（谁在监听、防火墙规则、sshd 配置…）不入库；
--     本表只存"这个暴露面是有意放行的"这类推不出来的用户意图。
--   * kind：
--       listener     — 有意公网监听的端口，target 形如 "tcp/8443"
--       login        — 有意允许的登录方式，target 形如 "password" / "root_login"
--       admin_source — 信任的管理来源，target 形如 "113.73.171.14" / "10.0.0.0/8"
--   * 与端口登记（port_claim）同一"用户知识"模式：自然键 (kind, target)。

CREATE TABLE exposure_allow (
  id         INTEGER PRIMARY KEY,
  kind       TEXT    NOT NULL CHECK (kind IN ('listener', 'login', 'admin_source')),
  target     TEXT    NOT NULL,
  purpose    TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (kind, target)
) STRICT;

CREATE INDEX idx_exposure_allow_kind ON exposure_allow(kind);
