-- 007_proposals.sql · 安全提议与其意见、决定记录
--
-- 设计见 docs/server-security.md：
--   * 提议是 sysmgr 的领域对象：动作 id + 参数 + 引用的 fact + 分析建议 + 回滚方式 + 来源 + 状态。
--   * 只增不改：要改参数或换动作就提交新提议并标 supersedes 旧提议，旧提议变 superseded。
--   * 意见是附件，不改变提议。
--   * 决定由设备身份签名批准/拒绝；执行结果写回本表。

CREATE TABLE proposal (
  id                 INTEGER PRIMARY KEY,
  action             TEXT    NOT NULL,
  args               TEXT    NOT NULL DEFAULT '{}',      -- 规范化 JSON
  args_hash          TEXT    NOT NULL,                   -- 规范化参数 JSON 的 SHA-256
  facts              TEXT    NOT NULL DEFAULT '[]',      -- JSON 数组：引用的 sysmgr fact
  analysis           TEXT    NOT NULL DEFAULT '',
  rollback           TEXT    NOT NULL DEFAULT '',
  source             TEXT    NOT NULL DEFAULT '',
  status             TEXT    NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','approved','rejected','executed','failed','rolled_back','expired','superseded')),
  supersedes         INTEGER REFERENCES proposal(id) ON DELETE SET NULL,
  created_at         INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,
  decided_at         INTEGER,
  decision_choice    TEXT    CHECK (decision_choice IS NULL OR decision_choice IN ('approve','reject')),
  decision_device    TEXT,
  decision_signature TEXT,
  executed_at        INTEGER,
  result             TEXT,                               -- JSON：{ok, code, stdout, stderr, error}
  closed_at          INTEGER
) STRICT;

CREATE INDEX idx_proposal_status ON proposal(status);
CREATE INDEX idx_proposal_supersedes ON proposal(supersedes);

CREATE TABLE proposal_comment (
  id          INTEGER PRIMARY KEY,
  proposal_id INTEGER NOT NULL REFERENCES proposal(id) ON DELETE CASCADE,
  author      TEXT    NOT NULL DEFAULT '',
  body        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX idx_proposal_comment_proposal ON proposal_comment(proposal_id);
