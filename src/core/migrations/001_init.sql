-- 001_init.sql · sysmgr 初始 schema（领域最小集）
--
-- 约定（见 docs/database.md）：
--   * 表名用单数；主键 id 为 INTEGER PRIMARY KEY（rowid 别名）
--   * 实体/查找表带 name(UNIQUE) + description；事件表另行设计
--   * 时间戳统一为 INTEGER（Unix 毫秒）
--   * 关系用关联表规范化；关联表用复合主键
-- 注意：此处只放 DDL。连接级 PRAGMA（WAL/foreign_keys…）在 core/db.ts 中设置。

-- 元信息 ---------------------------------------------------------------
CREATE TABLE setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- 查找表：标签（id + name + description 模板就适合这里） ----------------
CREATE TABLE tag (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE,
  description TEXT    NOT NULL DEFAULT '',
  color       TEXT,
  created_at  INTEGER NOT NULL
) STRICT;

-- 实体：项目 -----------------------------------------------------------
CREATE TABLE project (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE,
  description TEXT    NOT NULL DEFAULT '',
  path        TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

-- 实体：端口占用声明（sysmgr 自己的"用户意图"，系统并不知道） ----------
CREATE TABLE port_claim (
  id          INTEGER PRIMARY KEY,
  port        INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  protocol    TEXT    NOT NULL CHECK (protocol IN ('tcp', 'udp', 'both')),
  project_id  INTEGER REFERENCES project(id) ON DELETE SET NULL,
  description TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  UNIQUE (port, protocol)
) STRICT;

-- 关联：项目 ↔ 标签（多对多） ------------------------------------------
CREATE TABLE project_tag (
  project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  tag_id     INTEGER NOT NULL REFERENCES tag(id)     ON DELETE CASCADE,
  PRIMARY KEY (project_id, tag_id)
) STRICT, WITHOUT ROWID;

-- 便于按项目反查端口
CREATE INDEX idx_port_claim_project ON port_claim(project_id);
