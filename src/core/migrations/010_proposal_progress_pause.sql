-- 010_proposal_progress_pause.sql · 提议执行进度、打断与恢复
--
-- 设计见 docs/server-security.md：
--   * progress / progress_at：最近一次从执行者取到的进度快照（文本尾段、最近工具调用等）。
--   * paused_at：执行被用户打断的时间（status 仍为 approved、executor_ref 保留原 assignment）。
--   * resume_session_id：被打断时执行者的 ACP 会话 id，恢复时作为 resumeSessionId 派工继续。
--   * resume_count：已恢复次数。

ALTER TABLE proposal ADD COLUMN paused_at INTEGER;
ALTER TABLE proposal ADD COLUMN progress TEXT;
ALTER TABLE proposal ADD COLUMN progress_at INTEGER;
ALTER TABLE proposal ADD COLUMN resume_session_id TEXT;
ALTER TABLE proposal ADD COLUMN resume_count INTEGER NOT NULL DEFAULT 0;
