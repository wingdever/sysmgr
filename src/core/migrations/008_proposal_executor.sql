-- 008_proposal_executor.sql · 提议的执行者与移交记录
--
-- 设计见 docs/server-security.md：
--   * executor：批准后由谁执行——helper（sysmgr root 助手执行白名单动作）或
--     codebuddy（移交 CodeBuddy agent 执行复杂操作）。
--   * decision_approval：批准时收到的设备签名批准对象（交接给执行者调用助手时原样使用）。
--   * executor_ref：移交给外部执行者后的引用（如 codebuddy-service 的 assignmentId）。

ALTER TABLE proposal ADD COLUMN executor TEXT NOT NULL DEFAULT 'helper'
  CHECK (executor IN ('helper', 'codebuddy'));
ALTER TABLE proposal ADD COLUMN decision_approval TEXT;
ALTER TABLE proposal ADD COLUMN executor_ref TEXT;
