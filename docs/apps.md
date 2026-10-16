# 应用（apps 模块的设计：把"有界面的软件"聚合出来）

> 目标：回答"这台机器上装了哪些**有界面的应用**、它们各自**从哪来**（哪个包 / 哪个目录）、
> **怎么跑起来**（哪个可执行）、**现在在跑吗**（占用哪些端口）"。
> **不新增实体**——应用是既有事实的**聚合视图**。
> 相关：[database.md](database.md)（存什么 / 表原型）、[ports.md](ports.md)（证据 ≠ 结论）、
> [api.md](api.md)（接口）。

## 1. 结论：应用是「视图」，不是「实体」

最初设想新增一个 `app` 实体表（"应用 = 有界面的软件"）。落地时发现：那会引入**又一个
需要维护、且会与系统状态漂移的实体**。改为：

```
应用 = 主体（它是什么）          × 界面面（怎么用它）
        ├─ project（目录：你的）        ├─ desktop 文件（GUI）
        └─ package（pacman：它的）      └─ port（web / 服务）
```

`GET /api/apps` 实时把这几者 join 起来——**应用本身不落库**；唯一的持久化是一张
稀疏的**挂靠表** `desktop`（只记"你手工指派的归属"，见 §8）。

## 2. 为什么：两个正交的问题

一个正在跑的进程，其实回答**两个互不相关**的问题：

| 问题 | 锚点 | 落到 |
|---|---|---|
| 跑的是**哪个程序**？ | 可执行文件 / desktop 文件 / 包名 | **应用**（QQ、VSCode、alacritty） |
| 属于**我的哪个工作区**？ | 进程工作目录（`cwd ⊆ 项目目录`） | **项目**（blog、sysmgr） |

一个进程可以**同时**是"VSCode（程序）在跑 blog（工作区）"。所以 app 与 project
**正交、不应合并**——`project` 表因此**保持不变**。

### package 是 exe 的派生物，不存

```
可执行文件 /opt/QQ/qq ──pacman -Qo──▶ 包 linuxqq
qq.desktop（属于 linuxqq）──▶ Exec=linuxqq ──▶ /opt/QQ/qq
```

"QQ ↔ linuxqq" **能被推导**，不必存；存了反而会随包升级/改名**漂移**。

实测：`pacman -Qo` 支持**一次传多个文件**，本机 **194 个 desktop 全解析 ~70ms**
（其中 174 个能查到所属包，20 个无主）。
所以"归属"每次现推即可，**不镜像**。

## 3. 三个角色 + 一条铁律

| 角色 | 例子 | 真源 | 落库？ |
|---|---|---|---|
| **主体·项目** | `~/Projects/sysmgr` | 你 | ✅ `project`（已存在） |
| **主体·包** | `linuxqq` | pacman | ❌ 现查（`pacman -Qo`） |
| **界面·desktop** | `qq.desktop` | `.desktop` 文件 | ❌ 现读 |
| **界面·端口** | `tcp/5180` | `ss` + `port_claim` | 端口归属已落库 |

> **铁律：能推导的不存。**

推论：**v1 零存储** —— `apps` 模块**不新增任何表**。

## 4. "有界面"的判据

- **GUI**：有 `.desktop` 启动项（freedesktop 事实标准）。搜索目录按 XDG：
  `$XDG_DATA_HOME/applications`（默认 `~/.local/share/applications`）+
  `$XDG_DATA_DIRS` 下的 `applications`（默认 `/usr/local/share`、`/usr/share`；
  本机还含 flatpak 的 `exports/share/applications`）。同名条目**用户级覆盖系统级**。
  - `Type` 必须是 `Application`；`Hidden=true`（"已删除"）**丢弃**。
  - `NoDisplay=true`（有 desktop 但**不进菜单**，多为文件处理器/控制面板，本机 98/194）
    **默认不列**，`GET /api/apps?hidden=1` 才附带。
- **Web / 服务**：**有监听端口的项目**（sysmgr 自己就是：浏览器界面 + `tcp/5180`）。

> 浏览器型界面（sysmgr 这类）**没有** desktop 文件，它的"界面证据"就是**端口**。
> 所以判据不是"有 desktop"，而是"**有界面**"。

## 5. Exec 解析（真实数据的坑）

`Exec=` 不是裸命令，`parseExec()` 必须处理：

| 情况 | 例 | 处理 |
|---|---|---|
| 字段码 | `Exec=linuxqq %U` | 去掉 `%U %F %i …`（`%%` 还原为字面 `%`） |
| 引号 | `Exec=env "QT_QPA_PLATFORM=wayland;xcb" android-studio %f` | 按引号切词 |
| `env` 前缀 | 同上 | 跳过 `env` 与 `VAR=值`（含 `-i` / `-u NAME`） |
| 裸命令名 | `Exec=alacritty` | 按 `PATH` 查（`core/exec.ts` 的 `which`） |
| 绝对路径 | `Exec=/home/…/bin/code %F` | 直接用 |

解析不出的（`sh -c …`、`flatpak run …`）→ `exec = null`，仅按 desktop 展示（不失为一条应用）。

## 6. 归并规则（纯函数 `buildApps`）

1. **按解析后的「命令」归并**（可执行 + **字面参数**，去字段码/env 前缀）——即
   "**跑同一条命令的多个 desktop = 同一个应用**"：
   - `com.google.Chrome.desktop` 与 `google-chrome.desktop` 同为
     `Exec=/usr/bin/google-chrome-stable %U` → 合成**一个应用、两个启动项**。
   - 反过来，`Exec=steam steam://rungameid/1` 与 `…/rungameid/2`、wine 的
     `wine start … <不同目标>`：**同为 `/usr/bin/steam`（或 `wine`）但参数不同 → 各自独立**，
     否则会把不同的 Steam 游戏 / wine 目标错误地并成一条。
   - ⚠️ 不要只按 exe 归并（早期版本这么做过）：那样会把不相关的 wine 条目并成一条。
   - 顺带澄清：`Alacritty.desktop` 里的 "New Terminal" 是同一个文件的
     `[Desktop Action …]` **动作组**，不是第二个启动项——解析只认 `[Desktop Entry]` 组。
   - 应用名取"与 exe 基名一致"的启动项名，否则取首个非 `NoDisplay` 的。
2. **与项目合并**：归属 = **手工指派**（`desktop` 表，见 §8）**优先**，否则 exe 路径落在
   某个 `project.path` 内（最长前缀，复用 `matchProjectByCwd`）。命中项目后记为该项目的工作区；
   该项目若还有监听端口，则同一行显示 `界面：GUI + Web`（**被指派的应用同样如此**）。
3. **端口归属**（优先级从高到低）：
   - 项目归属（`claim.projectId`，或未登记时的 `suggestion.projectId`）；
   - 进程 `exe` 与应用的 `exec` **精确相等**（同一 exe 多个应用时取"主入口"）；
   - 进程所属**包**与应用的包相等（`pacman -Qo /proc/<pid>/exe`）。
     最后一条让 `QQ` 这种"`Exec=linuxqq` 是包装脚本、真实进程在 `/opt/QQ/qq`"的也能归位
     （实测 QQ 的 4 个端口全部归位）。
4. `dir`（安装目录）：命中项目时取项目目录；否则取 exe 的上溯目录，并**去掉末尾的
   `bin`/`sbin`/`lib`/`libexec` 段**（`…/VSCode-linux-x64/bin/code` → `…/VSCode-linux-x64`）。

## 7. 接口（`GET /api/apps`，详见 api.md）

一行一个应用：

| 名称 | 来源 | 可执行 | 界面 | 端口 |
|---|---|---|---|---|
| QQ | 包 `linuxqq` | `/usr/bin/linuxqq` | GUI + Web | `tcp/4001`…（按包归位） |
| Code | 目录 `~/Software/VSCode-linux-x64`（无主·解压安装） | `…/bin/code` | GUI | — |
| Alacritty | 包 `alacritty` | `/usr/bin/alacritty` | GUI | — |
| sysmgr | 项目 `sysmgr` | — | Web | `tcp/5180` |
`stats` 给出：应用总数 / GUI / Web / 有包 / **无主**（有 GUI 但无 pacman 包）/ 运行中。

## 8. 证据 ≠ 结论（沿用 ports 的原则）

desktop 的 Name/Exec/Icon、包归属、进程 exe、监听端口，全是**实时证据、不落库**。
**应用本身仍不建 `app` 实体表**；只为**推不出来的部分**加了一张稀疏的**挂靠表**：

```sql
-- 003_desktop.sql（已实现）
CREATE TABLE desktop (
  id         INTEGER PRIMARY KEY,
  path       TEXT    NOT NULL UNIQUE,     -- 自然键：.desktop 文件绝对路径
  project_id INTEGER REFERENCES project(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
```

- **它和 `port_claim` 是同一个模式**：拿系统实体的**自然键**当主键，挂上"人给的关系"。
  ```
  port_claim : (port, protocol) → project_id   「这个端口给谁用」
  desktop    : path             → project_id   「这个启动项属于谁」
  ```
- **只存知识**：`Name/Exec/Icon/Categories/包归属` 一律实时推导，**绝不入库**
  （存进去就是每升一次包漂移一次）。行的数量是"你动过的启动项数"，通常个位数。
- **为什么推导不够**：你自己写的启动项（如 `~/.local/share/applications/我的博客.desktop`，
  `Exec=firefox %u`）——exe 落在项目目录**外**，`exec ⊆ project.path` **必然推不出来**，
  只能靠手工指派来表达。写入收口在 apps：`POST /api/apps/assign`。
- 删除项目 → `ON DELETE SET NULL`：挂靠行保留、归属落空（与 `port_claim` 一致）。

将来若还要**包备注**，用同一个挂靠模式再加即可（稀疏，只记你在意的包）：

```sql
-- 尚未实现
package_notes(name PK, description, created_at, updated_at)
```

## 9. 文件分工与依赖

| 文件 | 职责 |
|---|---|
| `desktop.ts` | 证据：枚举 `.desktop`、解析 `Exec`（纯函数，可单测） |
| `model.ts` | 聚合：`pacman -Qo` 批量归属 + 项目匹配 + 端口归并（`buildApps` 纯函数） |
| `store.ts` | 挂靠表仓储：`desktop` 的指派（自然键 `path`） |
| `routes.ts` | 接口：`GET /api/apps`、`POST /api/apps/assign` |
| `index.ts` | 模块声明（`summary` 给出 GUI / 无主计数） |
| `web/modules/apps.js` | 视图：应用表 + 过滤 + 指派下拉 |
| `web/modules/apps.css` | 模块专属样式 |

依赖方向：**`apps → ports → projects`**（apps 是叶子，无人依赖它，故不成环）。

## 10. 观察视角：desktop 文件（desktops 模块）

应用是**结论**，为了干净会**丢弃**一部分 `.desktop`（`NoDisplay`、非 `Application`、
`Hidden`、缺字段）。要问"*系统里到底有哪些 desktop？某个为什么没进应用？*"，看
**`desktops` 模块**：它把 `.desktop` **原样**列出（含被丢弃的每一类），给出
**未进应用的原因**与**原始文件内容**。

- `GET /api/desktops` 的一条 == 一个 `.desktop` 文件；`status ∈ app/no-display/hidden/
  not-application/invalid`，`reason` 说明原因。
- 归属应用与本文**同口径**（只用进菜单的启动项建应用，按 `commandKey` 交叉引用）。
- 全部实时读取、**不落库**；依赖链 `desktops → apps → ports → projects`。
- 详见 [desktops.md](desktops.md)。
