-- 014_resource_audit.sql · 资源热点审计（推给 CodeBuddy 编写分析文档）
--
-- 设计见 docs/server-security.md：
--   * resource_audit：每次「推给 CodeBuddy 识别」的记录；
--     focus 存当时的热点应用快照（JSON），doc_path 指向 CodeBuddy 写出的 Markdown 文档，
--     status 由文档是否存在推导（dispatched / ready / failed）。

CREATE TABLE resource_audit (
  id            INTEGER PRIMARY KEY,
  created_at    INTEGER NOT NULL,
  assignment_id TEXT,
  doc_path      TEXT    NOT NULL,
  focus         TEXT    NOT NULL DEFAULT '[]',
  status        TEXT    NOT NULL DEFAULT 'dispatched',
  note          TEXT    NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX idx_resource_audit_time ON resource_audit(created_at);
