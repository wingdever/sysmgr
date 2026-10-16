-- 004_unmanaged.sql · 未托管软件的挂靠表
--
-- 设计见 docs/unmanaged.md：
--   * 「未托管软件」= pacman **不认识**的软件（不是 AUR/外部包——那些 pacman 认识，
--     由 packages 模块负责）。典型：官方 tarball（~/Software/VSCode-linux-x64）、
--     自装 SDK（/opt/JLink_*、~/flutter-sdk）、AppImage。
--   * **发现是实时的**：白名单根目录的下一层现场扫描（scan.ts），结果**绝不入库**。
--     路径、版本、可执行文件、.desktop 关联、运行状态全部可推导。
--   * 本表只存**推不出来的用户知识**：他确认"留"还是"待清理"、备注、归属项目。
--     与 `port_claim`（自然键 port+protocol）、`desktop`（自然键 path）**同一模式**。
--   * **稀疏**：没有行 = 未确认。删除行由 store.ts 在"三项都空"时自动完成。
--   * **sysmgr 不替你删文件**：`verdict='cleanup'` 只是"我确认这是残留"的记录，
--     删不删、怎么删是你自己的事（删除用户数据与启停服务是不同风险等级）。

CREATE TABLE unmanaged (
  id         INTEGER PRIMARY KEY,
  -- 候选的绝对路径（自然键）：目录，或 AppImage / PATH 里的单个可执行文件
  path       TEXT    NOT NULL UNIQUE,
  -- 结论：keep=保留；cleanup=待清理；NULL=尚未定论（只存了备注/归属）
  verdict    TEXT    CHECK (verdict IN ('keep', 'cleanup')),
  note       TEXT    NOT NULL DEFAULT '',
  -- 归属项目；项目被删时解除归属（不级联删本行，结论与备注保留）
  project_id INTEGER REFERENCES project(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 便于按项目反查
CREATE INDEX idx_unmanaged_project ON unmanaged(project_id);
