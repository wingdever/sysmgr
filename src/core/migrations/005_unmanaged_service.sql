-- 005_unmanaged_service.sql · 未托管服务的挂靠表
--
-- 设计见 docs/unmanaged-services.md：
--   * 「未托管服务」= **systemd 不管、也没被 pacman 包托管**、放在 ~/Service 下的
--     常驻服务（数据库/推理引擎/后台核心这类，消费者是**别的程序**）。
--     与「未托管软件」（unmanaged 模块，消费者是**人**）是同一条边界的另一格。
--   * **发现是实时的**：~/Service 下一层现场扫描（scan.ts），结果**绝不入库**。
--     路径、启动入口、是否在跑、监听端口、配置/依赖清单全部可推导。
--   * 本表只存**推不出来的用户知识**：用途备注、**启动方式**（自动探测不到时）、归属项目。
--     与 `unmanaged` / `desktop` / `port_claim` **同一挂靠表模式**。
--   * **稀疏**：三列（note / start_hint / project_id）全空时 store.ts 自动删行。
--   * **本模块只读观察**：不启停服务（系统的启停归 services 模块 / 特权助手）。

CREATE TABLE unmanaged_service (
  id         INTEGER PRIMARY KEY,
  -- 候选的绝对路径（自然键）：~/Service 下的一个目录
  path       TEXT    NOT NULL UNIQUE,
  -- 用途备注：这个服务干嘛用的、由谁连它
  note       TEXT    NOT NULL DEFAULT '',
  -- 启动方式：自动探测不到入口时，人补上的启动命令（事实推不出来）
  start_hint TEXT    NOT NULL DEFAULT '',
  -- 归属项目；项目被删时解除归属（不级联删本行，备注保留）
  project_id INTEGER REFERENCES project(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 便于按项目反查
CREATE INDEX idx_unmanaged_service_project ON unmanaged_service(project_id);
