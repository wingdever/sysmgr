# 端口登记（ports 模块的持久化设计）

> 目标：回答"**每一个监听端口究竟服务于什么功能**"，并把答案持久化下来。
> 相关：`docs/database.md`（存什么 / 表原型）、`docs/api.md`（接口）。

## 1. 核心：证据 ≠ 结论

| | 证据（evidence） | 结论（purpose） |
|---|---|---|
| 是什么 | 进程、cmdline、cwd、属主、所属包、systemd 单元 | "这个端口是给谁、干什么用的" |
| 谁能知道 | **系统随时能查** | **只有人能定** |
| 是否稳定 | 易变（重启就换） | 稳定（是人的知识） |
| 落库？ | ❌ 实时算 | ✅ 必须落库 |

因此系统**不镜像** `ss`/`/proc` 的输出（那只是证据）；只把**人的判断**存进
`port_claim`。证据永远实时取。

## 2. 流程：发现 → 建议 → 确认

```
① 扫监听端口（model.ts，实时）
        ↓  收集证据
② 推断候选用途 + 来源/置信度（suggest.ts，实时，不落库）
        ↓  人在界面确认 / 修改
③ 写入 port_claim（registry.ts，落库）  ← 只有这一步持久化
```

推断优先级（`suggestPurpose`）：

| 证据 | 推断 | source |
|---|---|---|
| 进程 cwd 落在某个 `project.path` 内 | 用**项目名**作用途 | `project` |
| 端口号命中 `known_port` | 用服务名（如 postgresql） | `known-port` |
| 有 cmdline / 进程名 | 用命令行 | `process` |
| 都没有 | 留空，等人工 | `none` |

`matchProjectByCwd` 取**最长的、路径边界正确**的前缀（`…/blogger` 不会命中 `…/blog`）。

## 3. 三态对账表

`GET /api/ports/registry` 把"实时"与"登记"合并：

| 状态 | 含义 | 价值 |
|---|---|---|
| `matched` | 已登记且正在监听 | 符合预期 |
| `unclaimed` | 正在监听但未登记 | **待探索清单** |
| `idle` | 已登记但未监听 | 本该在跑却没跑 |

## 4. 数据模型

```sql
-- 端口登记（port_claim）：只存结论
port_claim(
  id, port, protocol,            -- 自然键 (port, protocol)，protocol ∈ tcp|udp|both
  purpose,                       -- 用途短名：服务于什么功能
  description,                   -- 补充说明
  project_id → project(id),      -- 归属项目（可空）
  unit,                          -- systemd 单元（可空）
  source,                        -- manual | suggested
  created_at, updated_at
)

-- 常见端口（known_port）：纯查找表，种子数据见 002 迁移
known_port(port, protocol, name, description, PRIMARY KEY(port, protocol))
```

`protocol='both'` 表示该编号的 TCP 与 UDP 归同一用途；`getClaim` 匹配时会兼顾。

> `project_id` 指向的 `project` 表归 **`projects` 模块**所有（`projects/store.ts`）。
> ports 只**读**项目（做 `cwd` 归属推断、自动登记），归属的写入口是
> `POST /api/ports/associate`（只改 `project_id`，不动 `purpose`）。
> 依赖单向：`ports → projects`，见 `architecture.md` §3。
> 删除项目时 `project_id` 置空（`ON DELETE SET NULL`），端口登记保留。

**证据不落库**：进程/cwd/cmdline 每次实时从 `ss` + `/proc` 取。
若将来需要**占用历史/漂移提醒**，再引入 append-only 事件表
（形状是 `(ts, port, protocol, pid, name, cmdline, cwd, user)`，
不是数值时序的 `observation`）。

## 5. 文件分工

| 文件 | 职责 |
|---|---|
| `model.ts` | 证据：`ss` 解析 + `/proc` 补全（已有） |
| `suggest.ts` | 推断：证据 → 候选用途（纯函数） |
| `registry.ts` | 仓储：`port_claim` / `known_port` 读写（项目读写见 `projects/store.ts`） |
| `reconcile.ts` | 对账：实时 × 登记 → 三态视图（纯函数） |
| `routes.ts` | 接口：registry / claim(POST) / associate(POST) / claim(DELETE) / known |
| `web/modules/ports.js` | 视图：三态表 + 内联编辑对话框 |
