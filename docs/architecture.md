# 架构设计

## 1. 定位与原则

sysmgr 是**整个系统的管理控制台**：core 提供地基，各功能以**插件式模块**接入。

1. **子系统无关的地基**：`core/` 不包含任何某个子系统的知识。
2. **模块自包含**：一个模块 = 路由 + 领域逻辑 + 前端视图 + 权限声明。
3. **读写分离**：只读免 root；写操作走独立特权执行器（Phase 2）。
4. **安全默认**：仅监听回环、无 shell 调用、外部输入白名单校验。
5. **薄 Controller**：路由只做入参解析 → 调 Model → 组装响应。

## 2. 分层与目录

```
src/
├── app.ts                 组合根（composition root）：装配 core + 模块
├── core/                  与子系统无关的地基
│   ├── config.ts
│   ├── types.ts           Route / Module / ActionSpec / HostStats …
│   ├── router.ts          路径模板匹配
│   ├── routes.ts          core 级路由
│   ├── registry.ts        模块注册表（路由聚合 / 概览聚合 / 动作清单）
│   ├── context.ts         AppContext（registry + db），贯穿 core 与模块
│   ├── db.ts              SQLite 连接与迁移（node:sqlite，零依赖）
│   ├── migrations/        纯 SQL 迁移（001_init.sql …）
│   ├── exec.ts            run() 安全子进程 + isSafeArg() / isValidUnitName()
│   ├── format.ts          humanBytes / parseHumanBytes
│   ├── host.ts            主机信息
│   ├── fs.ts              只读目录浏览（"选择路径"类界面共用）
│   ├── privileged.ts      特权助手客户端（agentAvailable / callAgent）
│   ├── server.ts          HTTP 服务器与分发
│   └── static.ts          静态资源服务（View）
├── modules/
│   ├── packages/          功能模块：pacman / AUR（含依赖图）
│   ├── services/          功能模块：systemd 单元（观察 + 启停；含 control.ts 的 argv 单点构造）
│   ├── projects/          功能模块：项目登记（领域实体，被 ports 单向依赖）
│   ├── ports/             功能模块：监听端口 + 端口登记
│   ├── apps/              功能模块：应用聚合视图（desktop + 端口，仅一张挂靠表）
│   ├── desktops/          功能模块：.desktop 文件观察（原样清单 + 为何未进应用）
│   ├── unmanaged/         功能模块：pacman 之外的软件（白名单有界扫描 + 稀疏判断表）
│   ├── unmanaged-services/ 功能模块：~/Service 下的未托管服务（入口探测 + 运行态；只读观察）
│   ├── storage/           功能模块：磁盘 / 分区 / 挂载 / 目录占用（全只读，无表）
│   └── processes/         功能模块：本机进程（列表 / 树 / 详情；全只读，无表）
└── helper/                特权执行器（root）：actions.ts（白名单）+ agent.ts（socket 服务）
```

MVC 映射：

| 层 | 职责 | 位置 |
|---|---|---|
| **Model** | 领域模型 / 查询与操作 | `modules/<id>/model.ts`（+ `core/` 基础设施） |
| **Controller** | HTTP 路由、参数校验、JSON 组装 | `core/routes.ts`、`modules/<id>/routes.ts` |
| **View** | 页面与交互 | `web/`（外壳 `app.js` + `web/modules/<id>.js`） |
| **Execution** | 特权操作（白名单动作） | `src/helper/`（root；Web 服务经 `core/privileged.ts` 调用） |

> 在经典三层之外增加 **Execution** 层：一个能管理系统（装软件、启停服务、挂载磁盘）
> 的服务若跑成 root，风险不可接受。特权必须收敛到一个极小、只认白名单动作的进程。
> **已落地**：services 的 system 范围动词；其余动作仍只是声明（见 `docs/services.md`）。

## 3. 模块接口（插件契约）

定义于 `core/types.ts`：

```ts
interface Module {
  id: string;                 // 唯一标识，同时是路由/视图的命名空间
  title: string;
  description?: string;
  routes: readonly Route[];   // 路径一律以 /api/<id>/ 命名空间
  summary?: () => Promise<SummaryItem[]>;   // 首页概览卡片（可选）
  actions?: readonly ActionSpec[];          // 需要特权的写操作声明（Phase 2）
}
```

约定：

- **路由命名空间**：模块路由必须以 `/api/<id>/` 开头，避免冲突。
  固定子路径（如 `updates`）与带参路径（如 `info/:name`）通过具名段区分。
- **概览聚合**：`registry.overview()` 并发调用各模块 `summary()`；
  单模块失败不影响整体（`Promise.allSettled`）。
- **动作声明**：写操作不直接实现，而是先声明 `ActionSpec`；
  Phase 2 的特权执行器只接受"已声明"的动作。
- **模块间依赖**：默认各模块彼此独立；确需共享领域实体时，依赖必须**单向**。
  现状：`ports` **单向依赖** `projects`（读项目做归属推断、写项目做自动登记）；
  被依赖的 `projects` 不反向 import `ports`，避免循环依赖。项目实体的仓储归
  `projects`（`store.ts`），端口的归属写入仍由拥有 `port_claim` 的 `ports` 负责
  （`POST /api/ports/associate`），跨模块只走这层单向调用。
  另一个例子：`apps` 单向读取 `ports`（监听端口 / 登记）与 `projects`，
  依赖链为 **`apps → ports → projects`**；`apps` 是叶子，无人依赖它，故不成环。
  `desktops` 复用 `apps` 的证据层（`desktop.ts`）做**.desktop 文件观察**，
  依赖链为 **`desktops → apps → ports → projects`**，仍是单向、无环。
  `unmanaged` 复用 `apps` 的归属/入口推导（`installRoot` / `resolveOwners` /
  `loadLaunchers`）并读 `ports` 的监听进程，依赖链为
  **`unmanaged → apps → ports → projects`**（同向，复用而非反依赖）——
  `unmanaged` 也读/写 `projects`（"登记为项目"），方向与 `ports` 一致，仍无环。
  `unmanaged-services` 读 `ports` 的监听进程做"运行态"判定、读 `projects` 做同名提醒，
  依赖链为 **`unmanaged-services → ports → projects`**（与 `unmanaged` 并列，彼此不 import）——
  它只看 `~/Service`，`~/Service` 已从 `unmanaged` 白名单移出，由它专门接管。
  `processes` 读 `ports` 的监听进程，用于在**单进程详情**里显示"它在听哪个端口"，
  依赖链为 **`processes → ports`**（`ports` 不认识 `processes`，单向无环）。

## 4. 请求数据流

```
浏览器 (web/app.js)
   │  导航由 GET /api/modules 生成；模块视图按 id 动态 import /modules/<id>.js
   ▼
core/server.ts  ── Host 白名单校验 · 按 (method,path) 分发
   ▼
core/router.ts  ── 路径模板匹配（core 路由 + 各模块路由）
   ▼
modules/<id>/routes.ts  ── 取 query/params
   ▼
modules/<id>/model.ts   ── execFile(argv, {shell:false})   ← 无 shell，无注入
   ▼
pacman / du / journalctl …（只读）
   ▼
纯解析函数 ──► JSON 响应 ──► 浏览器渲染
```

## 5. 技术选型

| 方面 | 选择 | 理由 |
|---|---|---|
| 语言 | TypeScript | 与 `deepseek-harness` 一致；类型约束利于正确性 |
| 运行时 | Node ≥ 22.6（本机 26） | **原生执行 TS**，开发零构建 |
| HTTP | `node:http`（内置） | 零运行时依赖 |
| 持久化 | `node:sqlite`（内置） | SQLite，**零依赖**；只存 sysmgr 的领域数据（见 [database.md](database.md)） |
| 路由 | 自建轻量模板匹配 | `core/router.ts`，支持 `:param` |
| 前端 | 原生 ES Module + 模块化视图 | 与 `~/Projects/webpage` 风格一致；`web/modules/<id>.js` 即插件式前端 |
| 类型检查 | `tsc --noEmit` | 只检查，不产出 JS |
| 测试 | `node:test`（内置） | 零依赖；覆盖纯函数与注册表 |

### 为什么用 argv 数组而非 shell 字符串

`execFile(bin, [args...], { shell: false })` 不经过 shell，因此不存在
`;`、`|`、`$( )`、反引号、通配符展开等注入面。所有外部输入（包名、单元名）
先经 `isSafeArg()` 校验。

### 持久化：只存用户知识，不镜像系统状态

`packages` / `ports` 读到的都是系统已有的事实（pacman、`/proc`、`ss`），它们是
**真源**，因此**不镜像入库**——否则会引入"库 vs 系统"不一致。数据库只存
**sysmgr 自己的领域数据**：用户意图（端口归属）、注解/标签、关系、历史、设置。

- 访问方式：Node 内置 **`node:sqlite`**，零依赖。
- 迁移：`src/core/migrations/NNN_*.sql`，纯 SQL、只增不改，`PRAGMA user_version` 追踪。
- 连接：`openDatabase()` 统一设置 WAL / `foreign_keys=ON` / `busy_timeout`。
- 共享：`AppContext { registry, db }` 贯穿；模块经 `RequestContext.db` 使用，**无需改 core**。

完整设计（表原型、schema、约定）见 [database.md](database.md)。

### 外部工具依赖

- **`checkupdates`**（`pacman-contrib`）优先用于检查更新（临时库，不污染主 sync db）；
  未安装则退化为 `pacman -Qu`，响应中以 `source` 标明来源。**不强依赖**。

## 6. 如何新增一个模块（以 services 为例）

1. `src/modules/services/` 下建 `index.ts`、`routes.ts`、`model.ts`、`types.ts`。
2. `routes.ts` 导出 `Route[]`，路径以 `/api/services/` 开头。
3. `index.ts` 导出 `Module`（含 `summary`、`actions`）。
4. 在 `src/app.ts` 的 `createRegistry([...])` 中加入该模块。
5. 前端加 `web/modules/services.js`（导出 `render(panel)`）——导航会自动出现；
   模块专属样式放 `web/modules/services.css`，在 `render` 开头 `await loadStyle(...)` 加载。
6. 若要写操作：先在 `actions` 里声明（`ActionSpec`），**再**在 `src/helper/actions.ts`
   的白名单里实现（`tests/services.test.ts` 的棘轮断言会强制这两步一致）。
   若某类操作不需要 root（如用户级 systemd），可以不走助手、由模块直接执行。
7. 若要持久化，用处理函数里的 `ctx.db`（`RequestContext` 已含共享连接）；
   需要新表时在 `src/core/migrations/` 加 `NNN_*.sql`——**仍然不需要改 core**。

**无需改动 core。**（services 新增时唯一的 core 改动是"加一个 client 文件
`core/privileged.ts`"，那是**执行层**的通用设施，不是 services 的领域代码。）

## 7. 分期路线

### Phase 1 · 只读（已完成）
- core：主机概览（OS/CPU/内存/磁盘）、SQLite 持久化地基（连接 + 迁移）。
- `packages`：已安装、可更新、孤儿/外部、搜索、详情、缓存；
  以及**包依赖图**——把包间依赖当有向图渲染（`pacman -Qi` 全量 ~0.2s 实时算、不落库）：
  **可调参数的子图探索器**（中心 / 方向 / 深度 / 是否隐藏中心 / 最小连接数 / 节点上限，
  带中心时用分层布局、排除中心时用力导向；点节点换中心、可缩放平移）
  + **全系统概览**（枢纽排行 + 被依赖最多者的骨架图）。前端**手写 SVG**、零依赖。
- `projects`：项目登记（名称 / 目录 / 说明）——sysmgr "用户知识"的骨架；
  项目目录用于把进程 `cwd` 归到项目，端口归属落在 `port_claim.project_id`。
- `ports`：监听端口、占用进程、工作目录（"属于哪个项目"）、对外暴露高亮；
  以及**端口登记**（`port_claim` + `known_port`）——把"这个端口服务于什么功能"
  落库，并与实时监听做**三态对账**（详见 [ports.md](ports.md)）。
- `apps`：**应用聚合视图**（"有界面的软件"）——主体（pacman 包 / 本地目录 / 项目）×
  界面面（`.desktop` 启动项 / 监听端口）。**不建实体表**：包归属 / 可执行 / 端口
  全部实时推导（详见 [apps.md](apps.md)）。
- `desktops`：**`.desktop` 文件观察**——把 `.desktop` 原样列出（含应用页会丢弃的
  `NoDisplay` / 非 `Application` / 无效条目），说明**为何没进应用**，并支持查看原始
  文件内容。全部实时读取、不落库（详见 [desktops.md](desktops.md)）。
- `unmanaged`：**pacman 之外的软件**——白名单 + 有界的实时扫描（只列一层，绝不递归全盘），
  现场归类成 `unmanaged` / `pacman` / `project` / `toolchain` / `linkfarm` / `venv`，
  只把推不出来的三样（结论 / 用途 / 归属）落进一张稀疏挂靠表。
  **sysmgr 不替你删文件**（详见 [unmanaged.md](unmanaged.md)）。
- `unmanaged-services`：**`~/Service` 下的未托管服务**——systemd 不管、pacman 也不认识的
  常驻服务（数据库 / 推理引擎 / 后台核心）。`~/Service` 下一层实时扫描，现场判定
  **怎么启动**（顶层脚本 / 可执行 / npm 脚本 / compose 文件）、**在不在跑**（`exe`/`cwd`）、
  **听什么端口**（`ss`）以及运行时 / 配置 / 依赖清单，归类成 `running` / `stopped` / `unknown`；
  只把推不出来的三样（用途 / **启动方式** / 归属）落进一张稀疏挂靠表。
  **只读观察、不启停服务**（详见 [unmanaged-services.md](unmanaged-services.md)）。
- `storage`：**磁盘 / 分区 / 挂载 / 目录占用**——`lsblk`（**含 `df` 看不见的未挂载分区**）
  + `findmnt`（用量，按 `df` 口径算）+ `du`（目录占用，**按需**、只一层、不跨文件系统）。
  **全只读、无表、无特权**；不猜磁盘健康度（详见 [storage.md](storage.md)）。
- `processes`：**本机进程**——`/proc`（+ `/etc/passwd`）实时读，给出列表（排序 / 筛选）、
  **进程树**（父子关系）、**单进程详情**（命令行 / 工作目录 / 监听端口 / 祖先 / 子进程）。
  CPU% 是**生命周期平均**（同 `ps` 默认口径）。**全只读、无表、无特权、不结束任何进程**
  （详见 [processes.md](processes.md)）。
- 不引入 root，可安全常驻。

> 术语澄清：端口登记写的是**本机 SQLite**（无需 root），属于"自己的领域数据"；
> 它不同于需要 root 的**系统写操作**（装包/启停服务），后者归特权执行器。

### Phase 2 · 写操作（已开始：services 的启停）
- `services`（**已完成**）：读（单元/详情/定时器/启动耗时/日志）+ 写（启停/启禁用/
  重置失败）。写操作按 **scope** 分两条路：`--user` 由 Web 服务**直接执行（免 root）**，
  系统范围经 root 助手（`src/helper/`，socket 激活 + 空闲退出 + 白名单 + 串行化）。
  详见 [services.md](services.md)。
- 其余特权动作（`packages.install/remove/upgrade/clean-cache`、`ports.kill`）
  **仍只是声明**，待接到同一套白名单。
- Web 层**直接暴露写操作**（会话/CSRF/审计等**暂缓**，见下方范围约束）。

> ⛔ **范围约束（2026-10-16 起）**：暂不实现安全/鉴权/保密类功能
> （CSRF、会话令牌、审计、加密等），按"无恶意攻击"假设推进。
> 权限分层（Web 服务绝不 root、提权收敛到助手）仍然照做——那关乎**一致性**，
> 不只是安全。详见 `dev-status.md` 决策 10。

### Phase 3 · 更多模块
- `storage`（**已完成**：磁盘/分区/挂载/目录占用，全只读；**不做** SMART——那要 root）、
  `unmanaged-services`（**已完成**：`~/Service` 下的未托管服务，全只读、只观察不启停）、
  `processes`（**已完成**：本机进程，全只读、只观察不结束）、
  `network`、`security`、`proposals`、`filewatch`、`memory`、`resources`（**已完成**，详见 README）、
  `journal`（日志）、`hardware`（温度/风扇）——按**这台机器真实的痛点**排序。
- 是否提供 **web 终端**：威力大、**留到最后**再评估（安全类措施当前不在范围内）。
