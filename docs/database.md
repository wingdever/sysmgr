# 数据库设计（SQLite 持久化）

sysmgr 用 **SQLite** 持久化"自己的领域数据"。通过 Node 内置的
**`node:sqlite`** 访问——**零运行时依赖**，无需额外安装（本机 Node 26 / SQLite 3.53）。

---

## 1. 第一原则：存什么，不存什么

> **系统状态实时查，用户知识落库。**

`packages`、`ports` 等模块读到的都是**系统已有的事实**（pacman 数据库、`/proc`、`ss`），
这些是 **single source of truth**。把它们**镜像**进数据库，只会引入
"库里数据 vs 系统真实状态不一致"的问题。

| 入库（sysmgr 的领域数据） | 不入库（实时查询） |
|---|---|
| 用户意图：某端口归哪个项目 | 已安装包清单 |
| 注解 / 标签 / 备注 | 当前监听端口 |
| 实体间关系 | 进程、内存、磁盘用量 |
| 历史观测、操作审计（Phase 2） | 任何可从系统重新计算的值 |
| 设置项 | |

推论：**不建 `package` / `port` 镜像表**。要注解系统里的实体，直接以它的
**自然键**（包名、`(端口, 协议)`、单元名）作为引用，不复制实体本身。

> 同理，**`apps` 模块不建 `app` 表**：应用是"主体（包 / 目录 / 项目）× 界面面
> （desktop / 端口）"的**实时聚合视图**，包归属与可执行都能从系统现推
> （`pacman -Qo`）。存下来只会与系统状态漂移。详见 [apps.md](apps.md)。
>
> **`processes` 模块连一张表都不建**：进程是**短命**的（下一秒的 pid 集合就不同），
> 连"给进程加备注"都会挂到一个已经消失的 pid 上。清单 / 状态 / 父子关系全部从 `/proc`
> 现读。详见 [processes.md](processes.md)。

---

## 2. 表原型（不要一个模板套所有表）

按用途分四类；`id + name + description` 是**公共基线**，但只对某几类完整适用：

| 原型 | 形状 | 说明 | 例 |
|---|---|---|---|
| **lookup 查找表** | `id, name UNIQUE, description` | 纯枚举/分类，基线模板**完全适用** | `tag` |
| **entity 实体表** | 基线 **+ 领域强类型列** + 时间戳 | 有可查询/可约束的属性，**不能只有 name/desc** | `project`, `port_claim` |
| **relation 关联表** | 复合主键 `(a_id, b_id)` | 规范化多对多；**无需** id/name/desc | `project_tag` |
| **挂靠表** | `id, 自然键 UNIQUE, project_id → project` | 把"人给的关系"挂到**系统实体的自然键**上 | `port_claim`, `desktop`, `unmanaged`, `unmanaged_service` |
| **event 事件表** | `id, ts, type, payload…` | append-only，**不是** name/desc 形状 | `action_log`, `observation`（Phase 2） |
| **键值** | `key PRIMARY KEY, value` | 设置项 | `setting` |

把结构化数据塞进 `description` 会让 SQLite 的 `CHECK` / `UNIQUE` / 索引 / 外键**全部失效**，
校验被迫退回应用层——那不如用 JSON 文件。所以实体表**必须**有领域列。

---

## 3. 当前 schema

```
-- 001_init.sql
setting(key PK, value)
tag(id PK, name UNIQUE, description, color, created_at)
project(id PK, name UNIQUE, description, path, created_at, updated_at)
port_claim(id PK, port, protocol, project_id → project.id, description, created_at,
           UNIQUE(port, protocol))          -- 用户的"端口归属"声明
project_tag(project_id → project.id, tag_id → tag.id, PK(project_id, tag_id))

-- 002_port_registry.sql
port_claim += purpose, unit, source, updated_at     -- "这个端口服务于什么功能"
known_port(port, protocol, name, description, PK(port, protocol))   -- 常见端口查找表（已种子化）

-- 003_desktop.sql
desktop(id PK, path UNIQUE, project_id → project.id, created_at, updated_at)
                                     -- 用户的"启动项归属"声明（"这个应用属于哪个项目"）

-- 004_unmanaged.sql
unmanaged(id PK, path UNIQUE, verdict CHECK(verdict IN ('keep','cleanup')), note,
          project_id → project.id, created_at, updated_at)
                                     -- 用户的"未托管软件"判断（结论 / 用途 / 归属）

-- 005_unmanaged_service.sql
unmanaged_service(id PK, path UNIQUE, note, start_hint,
                  project_id → project.id, created_at, updated_at)
                                     -- 用户的"未托管服务"记录（用途 / 启动方式 / 归属）
```

端口登记的设计（证据/结论分离、三态对账、推断）见 [ports.md](ports.md)；
启动项归属的设计见 [apps.md](apps.md)；未托管软件的设计见 [unmanaged.md](unmanaged.md)；
未托管服务的设计见 [unmanaged-services.md](unmanaged-services.md)。

要点：

- `port_claim` 存的是**用户意图**（这个端口属于哪个项目），系统并不知道；因此它引用
  `project`，而不是去镜像 `ss` 的输出。`(port, protocol)` 唯一——一个端口只归属一处。
- `project_tag` 是**关联表**：复合主键、`WITHOUT ROWID`，删除任一端**级联**清理。
- `port_claim.project_id` 用 `ON DELETE SET NULL`：删项目时保留端口声明记录但解除归属
  （避免误删"这个端口被谁用过"的历史线索），需要时再手动清理。
- `desktop` 是**自然键挂靠表**，与 `port_claim` **同一模式**：`id PK + 自然键 UNIQUE + project_id FK`。
  自然键是 `.desktop` 文件的**绝对路径**。它只存**推不出来的知识**（这个启动项属于哪个项目），
  Name/Exec/Icon/包归属一律实时推导、**不入库**（否则每次升级包就漂移）。见 [apps.md](apps.md) §8。
- `unmanaged` 也是**自然键挂靠表**（自然键 = 目录/文件/入口的**绝对路径**），但**列最少**：
  只有 `verdict`（`keep`/`cleanup`，NULL = 未确认）、`note`、`project_id` 三样落库，
  路径 / 版本 / 入口 / 是否在跑全部实时推导。**自动保持稀疏**：三项全空时
  repository 直接**删行**，于是"撤销确认"就是"行消失"，不存在 `unknown` 这种值。
  见 [unmanaged.md](unmanaged.md) §5。
- `unmanaged_service` 是 `unmanaged` 的**兄弟挂靠表**（自然键 = 服务目录的**绝对路径**）：
  存 `note`（用途）、`start_hint`（**启动方式**，自动探测不到时人补）、`project_id`；
  路径 / 入口 / 运行态 / 端口 / 配置 / 依赖清单全部实时推导。同样**自动保持稀疏**（三列全空删行）。
  它只服务 `~/Service` 下的"未托管服务"，与 `unmanaged` 并列、互不引用。
  见 [unmanaged-services.md](unmanaged-services.md) §5。
- **表的归属**：`project`（+ `tag`/`project_tag`）归 **`projects` 模块**、`port_claim`（+ `known_port`）
  归 **`ports` 模块**、`desktop` 归 **`apps` 模块**、`unmanaged` 归 **`unmanaged` 模块**、
  `unmanaged_service` 归 **`unmanaged-services` 模块**。
  跨模块的归属写入统一走各模块自己的接口
  （ports 的 `POST /api/ports/associate`、apps 的 `POST /api/apps/assign`、
  unmanaged 的 `POST /api/unmanaged/register-project`），依赖保持单向、不成环
  （`unmanaged → apps → ports → projects`、`desktops → apps`、`unmanaged → projects`、
  `unmanaged-services → ports → projects`）。

约定：

- 表名用**单数**（`project` 而非 `projects`）。
- 主键一律 `INTEGER PRIMARY KEY`（rowid 别名）；人类可读键 `name` 加 `UNIQUE`。
- 时间戳统一 **`INTEGER`（Unix 毫秒）**：可排序、省空间、避免 NULL。
- 所有表用 **`STRICT`**：强制类型，类型不符会直接报错。

---

## 4. 迁移机制

- **纯 SQL、只增不改**，文件位于 `src/core/migrations/`。
- 命名：**`NNN_描述.sql`**（如 `001_init.sql`），按版本号升序执行。
- 版本追踪：**`PRAGMA user_version`**（不额外建表）。
- **每个迁移在单个事务内执行**：失败则整体回滚，且**不推进版本**。
- 迁移文件里**只放 DDL**。连接级 PRAGMA（WAL / foreign_keys…）在 `core/db.ts`
  打开连接时设置——它们不能在事务内执行。

新增一次迁移：新建 `006_xxx.sql`，重启即自动应用；已应用版本会被跳过（幂等）。

---

## 5. 连接级设置（`core/db.ts`）

| PRAGMA | 值 | 原因 |
|---|---|---|
| `journal_mode` | `WAL` | 并发读友好，读写不互相阻塞 |
| `foreign_keys` | `ON` | SQLite **默认关闭**外键，必须每连接显式开启 |
| `busy_timeout` | `5000` | 锁等待 5s，避免瞬时 `SQLITE_BUSY` |
| `synchronous` | `NORMAL` | WAL 下的安全/性能折中 |

数据库文件默认位于 **XDG 数据目录**：`~/.local/share/sysmgr/sysmgr.db`
（可用环境变量 `SYSMGR_DB` 覆盖）。放在数据目录而非项目目录，避免污染源码树。

---

## 6. 代码位置与模块访问

| 文件 | 职责 |
|---|---|
| `src/core/config.ts` | `dbPath` / `migrationsDir` |
| `src/core/db.ts` | `openDatabase` / `migrate` / `userVersion` / `listTables` |
| `src/core/migrations/*.sql` | schema 定义 |
| `src/core/context.ts` | `AppContext { registry, db }` |
| `src/index.ts` | 启动时打开库 + 跑迁移 |

模块通过 **`RequestContext.db`** 拿到共享连接（`RequestContext` 已含 `db: DatabaseSync`），
因此**模块使用持久化无需改动 core**。建议每个模块把 SQL 收敛在自己的
repository 里，不把裸 SQL 散落到路由中。

诊断端点：**`GET /api/db`** 返回路径、`schemaVersion` 与表清单。
