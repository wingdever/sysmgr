# desktop 文件观察（desktops 模块）

> 本文说明 `desktops` 模块：把本机的 `.desktop` 文件**原样**列出来观察。
> 与 [apps.md](apps.md) 是同一份证据的两个视角。

## 1. 它回答什么

[apps.md](apps.md) 里的「应用」是**结论**：把主体（包 / 目录 / 项目）与界面面
（desktop / 端口）join 之后的成品。为了得到一个干净的"软件清单"，它**会丢掉**
一部分 `.desktop` 条目：

| 被丢掉的 | 原因 | 本机实测（194 个文件） |
|---|---|---|
| `NoDisplay=true` | 不进菜单的辅助项（文件处理器、面板、wine 关联等） | **98** |
| `Type≠Application` | 如 `Type=Link`，不是可启动的应用 | 0 |
| `Hidden=true` | 声明为"已删除" | 0 |
| 缺 `Exec=` / `Name=` | 无法启动 | 1（`invalid`） |

> 后三类在**本机一个都没有** —— 表里列出它们是为了说明"为什么可能丢"，
> 不代表这台机器上真的发生了。真实分布看 `GET /api/desktops` 的 `stats`。

**desktops 模块回答的是另一个问题**：*"系统里到底有哪些 .desktop 文件？为什么某个
没出现在应用页？"* —— 它是观察窗口，不是清单。因此：

- 列出**全部** `.desktop` 条目（含上面每一类）；
- 给出每一条的**原始字段**与**未进应用的原因**；
- 支持查看**原始文件内容**。

## 2. 为什么不落库

`.desktop` 文件是**系统状态**（真源是文件系统），因此全部**实时读取、不建表**，
与 `packages` / `ports` / `apps` 一致（见 [database.md](database.md) §1）。
一次扫描约 194 个文件，实测 ~85ms，与 `GET /api/apps` 同量级。

唯一的持久化仍只有 apps 拥有的那张稀疏挂靠表 `desktop(path → project_id)`——那是
"用户知识"，不属于本模块的观察内容。

## 3. 状态（为什么进/没进应用）

`status` 由解析结果归类（`model.statusOf`，纯函数）：

| status | 含义 | 会出现在应用页？ |
|---|---|---|
| `app` | 合法 `Application`、`NoDisplay=false` | ✅ |
| `no-display` | 合法但 `NoDisplay=true` | ❌（除非 `?hidden=1`） |
| `hidden` | `Hidden=true`（声明已删除） | ❌ |
| `not-application` | `Type≠Application` | ❌ |
| `invalid` | 缺 `[Desktop Entry]` / `Exec` / `Name`，或文件读不到 | ❌ |

`reason` 是针对非 `app` 状态的人类可读说明。解析入口是
`desktop.ts` 的 `inspectDesktopEntry()`——它是**非有损**的：`parseDesktopEntry()`
现在只是它的一个"可采纳才算数"的薄封装，两者规则完全一致（同一处源码）。

## 4. 归属应用（与 apps 同口径）

每条 `.desktop` 还会显示它**归属于哪个应用**：

- 与「应用」页**同口径**——只用 `NoDisplay=false` 的启动项建立应用；
- 交叉引用按**命令键**（`exec` + 字面参数，`apps/model.ts` 的 `commandKey`）匹配，
  因此没有菜单项、但与某个可见条目同命令的 `.desktop` 仍能挂到同一个应用上；
- 仅由无菜单项构成的命令**不会**产生应用 → `appId` 为 `null`（页面上"未归入应用"）。

## 5. 接口

- `GET /api/desktops` —— 全部条目的观察视图（字段 + 状态 + 包归属 + 归属应用）。
- `GET /api/desktops/content?path=…` —— 某个**已枚举**文件的原始内容（只读，`≤256 KiB`）。

详见 [api.md](api.md#desktops-模块)。本模块**只有 GET**，没有任何写操作。

## 6. 文件

| 文件 | 职责 |
|---|---|
| `src/modules/desktops/types.ts` | 领域类型（`DesktopFile` / `DesktopStatus` / `DesktopStats`） |
| `src/modules/desktops/model.ts` | `statusOf` / `buildDesktops`（纯函数）+ 实时取证 `listDesktops` |
| `src/modules/desktops/routes.ts` | `GET /api/desktops`、`GET /api/desktops/content` |
| `src/modules/desktops/index.ts` | 模块声明 |
| `web/modules/desktops.js` / `.css` | 视图：过滤 + 表格 + 原始内容对话框 |

证据与解析本身复用 `apps/desktop.ts`（`loadInspections` / `inspectDesktopEntry` /
`toLauncher`），依赖保持单向：**`desktops → apps → ports → projects`**。
