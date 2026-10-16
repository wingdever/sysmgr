-- 003_desktop.sql · desktop 挂靠表：把"这个启动项属于哪个项目"落库
--
-- 设计见 docs/apps.md（§8）：
--   * **应用是视图，不建 `app` 实体表**；本表只存**推不出来的部分**。
--   * 自然键 = `path`（.desktop 文件绝对路径）——与 `port_claim` 的自然键
--     `(port, protocol)` 是**同一个模式**：拿系统实体的自然键当主键，挂上"人给的关系"。
--   * Name/Exec/Icon/Categories/包归属一律**实时推导**，绝不入库（否则每次升级包就漂移）。
--   * **稀疏**：只有被手工指派过的 desktop 才有行（本机 189 个里可能就几行）。

CREATE TABLE desktop (
  id         INTEGER PRIMARY KEY,
  -- .desktop 文件的绝对路径（自然键）
  path       TEXT    NOT NULL UNIQUE,
  -- 归属的项目；项目被删时自动解除归属（指派随之落空，不级联删除本行）
  project_id INTEGER REFERENCES project(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 便于按项目反查启动项
CREATE INDEX idx_desktop_project ON desktop(project_id);
