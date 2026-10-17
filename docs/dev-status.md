# sysmgr · 对话文档（可直接粘贴到下一轮对话上下文）

> 用途：开启新一轮对话时，把本文档粘贴进去，AI 即可接续本项目继续迭代。
> 与 `~/Projects/webpage/dev-status.md` 同一习惯。

## 项目基础信息

- 项目名称：**sysmgr** · Arch Linux 系统管理 Web 控制台
- 项目目录：`~/Projects/sysmgr/`
- 部署环境：Arch Linux + Node 26（**原生执行 TypeScript，无构建步骤**）
- 架构：**core + 插件式模块**；MVC 分层；**Execution 层已落地**（特权执行器）
- 界面：JSON API + 浏览器页面（原生 ES Module，前端亦模块化）
- 监听：`127.0.0.1:5180`（systemd **用户**服务，已 `enable --now` + `linger` 常驻）
- 当前阶段：**Phase 1 只读已完成**；**Phase 2 写操作已开始**（services 启停 / 本地登记）
- 现有模块：**`packages`**（包管理，含依赖图）、**`projects`**（项目）、**`ports`**（端口）、
  **`apps`**（应用聚合视图）、**`desktops`**（.desktop 文件观察）、
  **`services`**（systemd 单元：观察 + 启停）、**`unmanaged`**（pacman 之外的软件）、
  **`unmanaged-services`**（`~/Service` 下的未托管服务：只读观察）、
  **`storage`**（磁盘 / 分区 / 挂载 / 目录占用，全只读、无表）
- 持久化：**SQLite（Node 内置 `node:sqlite`，零依赖）**；只存领域数据（当前 **schemaVersion 5**）
- **范围约束（2026-10-16）**：⛔ **暂不做安全/鉴权/保密类功能，假设无恶意攻击。**
  专注功能与数据。详见"关键决策记录"第 10 条。

## 关键决策记录

1. **定位**：不是包管理器，是**整个系统的管理控制台**（对标 Cockpit/Webmin/YaST）。
   因此弃用原名 `pkgmgr`，改名 **`sysmgr`**。
2. **架构**：升级为 **core + modules**（插件式）。模块自声明 `routes`/`summary`/`actions`。
   新增模块**无需改 core**（只改组合根 `src/app.ts`）。
3. 后端 **TypeScript + Node**（与 deepseek-harness 栈一致）；Node 26 原生跑 TS。
4. 界面 **JSON API + 前端页面**；前端按模块拆分到 `web/modules/<id>.js`。
5. 写操作推后到 Phase 2，经**通用特权执行器**（unix socket + 白名单动作 `ActionSpec`）。
6. 首批只做 `packages` 模块（其余 services/storage/network/journal/hardware 后续）。
   随后新增 **`ports`** 模块验证插件契约——**core 未改动**，仅：
   加 `src/modules/ports/`、`src/app.ts` 注册一行、`web/modules/ports.js` 与 `ports.css`。
7. 安全基线：仅回环、Host 白名单、argv 数组无 shell、`isSafeArg()` 输入校验、
   路由命名空间 `/api/<id>/`。（**已冻结，见第 10 条；不再追加**。）
8. **持久化选型**：SQLite + Node 内置 **`node:sqlite`**（零依赖，SQLite 3.53）。
   **第一原则：系统状态实时查，用户知识落库**——不镜像 pacman/`/proc`/`ss` 的事实。
   表按**原型**设计（lookup / entity / relation / event / kv），而非"每表 id+name+desc"一刀切：
   `id + name + description` 是公共基线，**实体表必须加领域强类型列**（否则丢掉
   `CHECK`/`UNIQUE`/索引/外键），事件表则是时间戳+负载形状。用 `STRICT` 表。
   迁移为**纯 SQL、只增不改**（`src/core/migrations/NNN_*.sql`），`PRAGMA user_version` 追踪。
   首批建表（领域最小集）：`project` / `tag` / `project_tag` / `port_claim` / `setting`。
   详见 `docs/database.md`。
9. **部署**：`deploy/sysmgr.service` 已安装为 systemd **用户**服务并 `enable --now`
   （`loginctl` linger 已开，登出后常驻）。加固只保留**非挂载类**指令
   （NoNewPrivileges / RestrictAddressFamilies / RestrictNamespaces / LockPersonality /
   RestrictRealtime / RestrictSUIDSGID / SystemCallFilter / UMask）。
   **关键教训**：`PrivateTmp`/`ProtectSystem`/`ProtectHome`/`ReadWritePaths`/`ProtectKernel*`/
   `ProtectControlGroups` 等**挂载命名空间类**加固会让服务读不到命名空间外进程的
   `/proc/<pid>/fd`，使 `ss -p` 丢失 `users:(...)` 字段，**直接废掉 ports 的进程归属**；
   `MemoryDenyWriteExecute` 会杀 V8 JIT；`CapabilityBoundingSet=` 会让 `ss` 无法枚举套接字。
   详见 `docs/security.md` §6.2。

10. ⛔ **安全与保密暂缓（用户明确决定，2026-10-16）**：
    **暂时不投入任何时间/精力实现安全、鉴权、保密类功能，假设不存在恶意攻击。**
    这意味着：

    - **不做**：CSRF 防护、会话令牌、登录/鉴权、CSRF/Origin 校验、审计日志、
      加密、防重放等。
    - **话题到此为止**：默认信任本机环境与调用方；不要再主动提议、规划或实现这些。
    - **已存在的不动**：`Host` 白名单、仅回环、`isSafeArg()`、argv 无 shell、
      服务文件的非挂载类加固——都已就位且**零维护成本**，保留即可，不回退、
      也不继续加强（例如不要再纠结 `systemd-analyze security` 评分）。
    - **写操作从简**：Phase 2 的写操作**不必**等安全方案；直接实现即可
      （写操作仍需、且仅需经"通用特权执行器 + 白名单动作"这一**功能性**约束，
      那是为了正确性与不乱跑 root，而非安全对抗）。
    - `docs/security.md` 保留为**未来参考**，当前不作为实施指引。

11. **端口登记设计（2026-10-16）**：目标是回答"每个端口服务于什么功能"并落库。
    核心是 **证据 ≠ 结论**：
    - **证据**（进程/cwd/cmdline/所属包/单元）**实时查、不落库**；
    - **结论**（用途）**只有人能定 → 落库**进 `port_claim`。
    流程 = **发现 → 建议 → 确认**（`suggest.ts` 推断候选用途，人确认后写库）。
    - 推断优先级：项目（cwd ⊆ `project.path`，最长前缀）> `known_port` > 进程名。
    - **三态对账表**：`matched` 已登记且监听 / `unclaimed` 待探索 / `idle` 已登记未运行。
    - 预置 `known_port`（56 条）作为提示来源；`port_claim` 自然键 `(port, protocol)`
      （`protocol` 可为 `both`）。
    - **证据不落库**；将来若需占用历史/漂移，再加 append-only 事件表（非 `observation`）。
    - core 因此从"仅 GET"演进为**按 (method, path) 分发**（支持 POST/DELETE + JSON 体）。
    详见 `docs/ports.md`。

12. **项目管理模块（2026-10-16）**：新增 `projects` 模块，把"项目"从 ports 内部的暗数据
    提升为一等公民（CRUD：名称 / 目录 / 说明）。端口 ↔ 项目归属仍落在 `port_claim.project_id`。
    - **模块依赖单向**：`ports` → `projects`（读项目做 `cwd` 归属推断、写项目做自动登记）；
      `projects` **不**反向 import `ports`。项目仓储从此归 `projects/store.ts`。
      这是本项目**首个模块间依赖**，方向严格单向以避免循环依赖。
    - **归属写入收口在 ports**：新增 `POST /api/ports/associate`——只改 `project_id`、
      **不动用途**（已登记端口回填原字段；未登记端口用 `purpose` 建一条登记）。
      projects 前端调用它，从而**不跨模块直接写 `port_claim`**。
    - 删除项目 = `port_claim.project_id ON DELETE SET NULL`：端口登记保留，仅解除归属。
    - 原 `/api/ports/projects` 移除，统一用 `/api/projects`。
    - 前端 `web/modules/projects.js`：项目卡片（已关联端口 / 建议关联 / 手动关联），
      建议来自 `registry` 的 `suggestion.projectId`。共享原语（`.btn/.editor/…`）上移到 `styles.css`。

13. **项目「导入」＝内置目录浏览器（2026-10-16）**：projects 支持从本机目录导入项目——
    选定目录后**自动以目录名预填项目名**，再补说明。
    - **为什么不用浏览器原生目录选择器**：`webkitdirectory` / `showDirectoryPicker`
      出于隐私**不返回绝对路径**，拿不到 `/home/wing/Projects/blog`。
      sysmgr 跑在本机，故由**后端列目录**（只读）。
    - 该能力归 **core**（与子系统无关的只读基础设施，同 `host.ts`）：`src/core/fs.ts`
      + `GET /api/fs/dirs`。**只列目录、不读文件内容**；单目录上限 2000 项；
      不存在→`400`、无权限→`403`。
    - 前端目录浏览器：上级 / 快捷入口（主目录·Projects·Software·下载·文档·根）/ 显示隐藏目录 /
      路径直输+Enter / 行内「选择」；**已是项目的目录会标注**。也可在新建/编辑对话框点「浏览…」。

14. **应用模块（apps，2026-10-16）**：新增"应用"聚合视图，回答"这台机器上装了哪些
    **有界面的软件**、从哪来、在不在跑"。
    - **应用是视图，不是实体**：曾设想建 `app` 表，落地后否决——那会引入又一个会与系统
      状态**漂移**的实体。改为 `应用 = 主体（pacman 包 / 本地目录 / **项目**）× 界面面
      （`.desktop` 启动项 / **监听端口**）`的**实时 join**，**v1 零 schema 改动**。
    - 澄清**两个正交问题**：*跑的是哪个程序*（应用，锚在 exe/desktop/包）vs
      *属于哪个工作区*（项目，锚在 cwd）。故 `project` 表**保持不变**，
      VSCode（解压 tarball）**不是项目**，它的身份是 `Code.desktop`。
    - **"有界面"判据**：有 `.desktop`（GUI）**或**有监听端口的项目（Web，如 sysmgr 自己
      `tcp/5180` 就是浏览器界面）。
    - **只推导不存**：包归属 `pacman -Qo`（支持批量，实测 176 个 desktop 63ms）、
      desktop 的 Name/Exec/Icon、进程 `exe`、端口——全部实时；沿用"证据 ≠ 结论"。
    - 归并规则：按**解析后的命令**（可执行 + 字面参数）归并多个 desktop
      （同一命令合成一条；Steam 游戏 / wine 目标因参数不同而各自独立）。
      端口归属优先级：项目 > 进程 `exe` 精确匹配 > **进程所属包**匹配
      （最后一条让 QQ 这种"启动器是包装脚本、真实进程在 `/opt/QQ/qq`"的也归位）。
      `NoDisplay=true`（无菜单项，本机 98/194）默认不列，`?hidden=1` 才附带。
    - 实现坑：`Exec=` 要处理字段码 `%U/%F/%i`、引号、`env VAR=… prog` 前缀、
      裸命令名走 `PATH` 解析。
    - 为支撑"按进程 exe 归位"，ports 的 `PortProcess` 增加 **`exe`**
      （`/proc/<pid>/exe`，best-effort）。
    - 详见 `docs/apps.md`。

15. **desktop 挂靠表（apps v1.5，2026-10-16）**：给 apps 加一张**稀疏挂靠表** `desktop`，
    存"这个启动项属于哪个项目"——即**推不出来的那部分知识**。
    - **与 `port_claim` 同一个模式**：`id PK + 自然键 UNIQUE + project_id FK`。
      自然键 = `.desktop` 文件**绝对路径**。`port_claim` 挂 `(port, protocol)`，
      `desktop` 挂 `path`。
    - **仍然不建 `app` 实体表**：`Name/Exec/Icon/Categories/包归属` 一律实时推导、**不入库**
      （入库存的就是"每升一次包漂移一次"的镜像）。
    - **为什么推导不够**：自己写的启动项（`~/.local/share/applications/….desktop`，
      `Exec=firefox %u`）exe 落在项目目录外，`exec ⊆ project.path` 必然推不出来。
    - 归属优先级：**手工指派 > exe 推导**。被指派的应用**继承该项目端口**
      （于是可能显示 `GUI + Web`）——与既有推导规则保持一致。
    - 写入收口在 apps：`POST /api/apps/assign`（`{ paths: [...], projectId }`，
      `projectId: null` 即解除），与 `ports/associate` 同构。迁移 `003_desktop.sql`。
    - 迁移随之到 **schemaVersion 3**。

16. **desktop 文件观察（desktops 模块，2026-10-16）**：新增只读模块 `desktops`，把
    本机 `.desktop` 文件**原样**列出来观察。
    - **动机**：`apps` 是干净"结论"，会**丢掉** `NoDisplay`（本机 98/194）、非
      `Application`（如 `Type=Link`）、`Hidden`、缺字段的条目；用户需要能问
      "*系统里到底有哪些 desktop？某个为什么没出现在应用页？*"。
    - **不落库、无表**：与 packages/ports/apps 一致，`.desktop` 是系统状态、真源是
      文件系统。一次扫描 ~194 文件实测 ~96ms。
    - **非有损解析**：把 `desktop.ts` 的 `parseDesktopEntry` 拆成
      `inspectDesktopEntry()`（保留全部字段 + **原因代码**）+"可采纳才算数"的薄封装，
      两条路径规则**同源**；`status ∈ app/no-display/hidden/not-application/invalid`。
    - **归属应用与 apps 同口径**：只用"进菜单"的启动项建应用，按**命令键**
      （`commandKey`，从 apps/model 导出）交叉引用；故无菜单项但同命令的条目也能挂到
      同一个应用上，仅由无菜单项构成的命令则为"未归入应用"。
    - **可看原始文件内容**：`GET /api/desktops/content?path=…`，**只接受本次枚举到的
      文件**（拒绝任意路径读取），`≤256 KiB`。
    - 依赖链 **`desktops → apps → ports → projects`**（复用 `apps/desktop.ts` 证据层），
      单向无环。详见 `docs/desktops.md`。

17. **包依赖图（packages 模块，2026-10-16）**：`packages` 新增「依赖图」子页——把包与包之间
    的依赖关系当**有向图**渲染。边 `A → B` 表示「A 依赖 B」，**存在环**（非 DAG），
    故遍历按 BFS 深度 + 先到先落位，不做拓扑排序。
    - **能算 ≠ 能看**：`pacman -Qi`（**不带参数 = 全部已安装**）一次给出全部 1366 包的
      `Depends On`/`Provides`/`Version`，实测 ~0.19s，故**实时算、不落库**；
      但整张 1300+ 节点、7300+ 边的图是毛线团，所以给的是**可调参数的子图探索器**
      而不是某张固定的图：
      ① **子图探索器** `GET /api/packages/graph?name=…&depth=1..3&direction=both|deps|rdeps`
      `&excludeRoot=0|1&minDegree=N&limit=1..1500` —— 带中心时左列＝它依赖的、中＝中心、
      右列＝依赖它的（分层布局，点任一节点即换中心）；**排除中心**时没有"侧别"可言，
      改用**力导向**看簇。于是"所有依赖 glibc 的包、不含 glibc"只是这组参数的一个取值：
      `name=glibc&direction=rdeps&excludeRoot=1&limit=1500`（905 节点 / 4348 边）。
      ② **全系统概览** `GET /api/packages/graph/overview` —— 统计 + 枢纽排行 +
      **骨架**（被依赖最多的 N 个包及其相互依赖、力导向布局）。
    - **`viewDegree`＝本子图内的连接数**（不是全局度数）：排除中心后指向中心的边不计入，
      于是 154 个"只靠 glibc 相连"的包在此为 0 —— `minDegree` 降噪正是拿它做依据。
    - **证据层要点（依赖 token 不全是包名）**：`binutils>=2.28`（版本约束）、
      `awk`（虚拟提供）、`libreadline.so=8-64`（soname）。两轮归位：先按 `[<>=]` 切基名，
      再用 `Provides` 映射回真实包（Arch 的 `Provides` 里就带 soname）。
      两轮都归位不了才计入 `unresolved`（实测 **0**，如实上报、绝不伪造节点）；自环（自己的 soname）丢弃。
    - **前端零依赖**：不引 d3/cytoscape（项目原则：无构建、零运行时依赖），**手写 SVG**：
      邻域用分层布局，子图/骨架用 Fruchterman–Reingold，斥力走 **Barnes-Hut 四叉树**
      （O(n log n)/轮 —— 905 节点 O(n²) 会卡好几秒，实测改后整套渲染 551ms），
      并带**滚轮缩放 / 拖拽平移**（拖拽后吞掉那次 click）；确定性初值与迭代，同数据同结果。
      分层布局单列最多 40 个（其余收进"还有 N 个"，避免长成一条墙）；箭头收在节点边缘不藏进盒子。
      渲染器在 `web/modules/packages-graph.js`，样式 `web/modules/packages.css`。
    - 纯函数（`parseInfoBlocks`/`depBaseName`/`buildIndex`/`buildSubgraph`/`graphOverview`）
      全部可单测（`buildNeighborhood` 保留为 `buildSubgraph` 的便捷封装）；`loadIndex()` 才是实时取证。

18. **services 模块 + 特权执行器（2026-10-16）**：新增 `services` 模块（systemd 单元：
    状态 / 详情 / 定时器 / 启动耗时 / 日志），并**落地了 Phase 2 的特权执行器**——
    本项目**第一个写操作**。
    - **只读部分零存储**：单元状态、定时器、启动耗时、日志全部实时来自
      `systemctl`/`journalctl`/`systemd-analyze`，**不建表、无迁移**（schemaVersion 仍是 3）。
    - **结构化优先**：systemd ≥ 250 的 `--output=json` 取代脆弱的列对齐解析（本机 262）。
    - 两个实测坑：① `list-timers --output=json` 的 `left` 与 `next` 是**同一个绝对时间戳**
      （不是倒计时），`passed` 也对不上文本输出 → 模型层只给绝对时间，倒计时由前端现算；
      ② `systemctl show` 对不存在的单元**退出码 0**，只有 `LoadState=not-found` → 用属性判 404。
    - **"瞬态/运行期"概念**：`fileState` 取自 `list-unit-files`，`null`/`transient` 即
      **没有单元文件**（`systemd-run` 临时单元、`app-*.scope`）。界面只对
      `service/socket/timer/scope` 显示该徽标——`device`/`mount` 天然如此，全标就是噪声。
    - **写操作按 scope 分两条路**（见决策 19）。
    - 详见 `docs/services.md`。

19. **权限分层：user 范围免 root，system 范围经助手（2026-10-16）**：把"写操作"按
    **作用域**而非按功能切分，这是本模块最关键的取舍。
    - **`user` 范围**（`systemctl --user …`）操作的是**本用户自己的**单元，不需要任何特权；
      sysmgr 本身就是用户级服务，所以**本进程直接执行**——第一个写操作因此做到
      **零风险、零安装即可用**。
    - **`system` 范围**走独立的 root 助手（`src/helper/`），Web 服务**绝不**提权。
    - **助手形态**：systemd **socket 激活**（`deploy/sysmgr-agent.socket` 持有
      `/run/sysmgr/agent.sock`，只在有连接时拉起服务，监听 fd 经 fd 3 传入），
      **空闲 5 分钟自行退出** → 一个能提权的进程几乎从不驻留内存。
    - **访问控制**：`SocketMode=0600` + `SocketUser=<你>`（由 systemd 保证），
      只有该用户能连。systemd 建议的 `SO_PEERCRED` 校验 **Node 未暴露该 API**，
      故以 socket 属主作为等价手段（"无恶意攻击"假设下足够）。
    - **信任边界**：只收 `{action, args}`（**绝不接受命令字符串**）；动作必须在白名单内；
      参数在助手侧**再校验一次**；argv 数组 + `shell:false`；全局串行化。
    - **argv 单点构造**：`modules/services/control.ts` 的 `buildUnitCommand()` 是 user 与
      system 两条路**共用的唯一来源**，只差最前面一个 `--user`，因此不会漂移。
    - **`--no-block`**：作业类动词（start/stop/restart/reload）立即返回，避免卡住的服务
      把 HTTP 拖到 90s 超时；参数错误仍在入队前立即报错。`enable/disable/reset-failed`
      是同步操作，不加。
    - **`mask`/`unmask` 故意不在白名单**（mask 掉核心单元足以搞坏系统，收益极小）；
      **转义设备名**（`dev-disk-by\x2d….device`）不可操作（反斜杠不在 `isSafeArg` 白名单，
      这类内核生成的 device 单元本就不能启停）。
    - **不做独立审计文件**：每次执行只往 stdout 打一行（journald 收走），
      这是排查用的操作日志，不违背决策 10。
    - **棘轮测试**：`tests/services.test.ts` 断言"助手实现的 action id ⊆ 模块声明的"、
      "services 已声明的全部实现"、以及"其他模块声明了却没实现的只允许出现在一份
      显式待办清单里"——新增一个未实现的特权动作会让测试失败，防止无声扩散。

20. **unmanaged 模块：pacman 之外的软件（2026-10-16）**：新增 `unmanaged` 模块，
    回答"这台机器上还有什么软件是 pacman 不认识的、谁在管它、我确认过吗"。
    - **边界是三个格子**：**pacman 包**（含 AUR）/ **项目**（你自己的源码）/
      **未托管软件**（第三方成品）。判据是 **「真源在谁手里」**，不是"是不是你写的"。
      **「外部包」这个词被 `packages` 占了**（`pacman -Qm` 的 foreign 包，pacman
      *认识*它们），所以本模块叫**未托管软件**。
    - **为什么不按目录名判断（本机实测）**：`/opt` 下 19 个目录里 **17 个是 pacman
      （AUR）拥有的**；`~/Software` 下 14 个目录全是无主，却混着自装软件、**你自己的源码**、
      游戏/兼容层三种东西。按目录名猜会两头出错（把 AUR 包当"外部残留"、把你写的源码
      当未托管）。所以归属**必须现场问**：`pacman -Qo` → 项目表（最长前缀）→
      符号链接目标（npm/pipx/uv/cargo/flatpak）→ 目录本身是虚拟环境（见下）→
      目录内容是否全是链接。
      - **`~/Service` 于 2026-10-16 加入白名单**：它与 `~/Software` 是**同一类**
        （未托管软件），只差**消费者是谁**（人 / 别的软件）—— 那与"该不该扫"无关。
        加它之前先补了 **`venv`** 这条归类：**目录本身就是虚拟环境**（顶层有 `pyvenv.cfg`，
        名字不限、**隐藏项也算**，最常见的正是 `.venv`）→ `kind=venv`。
        理由：虚拟环境的 `bin/` 入口脚本与 shebang **写死了绝对路径、搬动即坏**，
        所以它必须有自己的一格，否则会一直被当成"可以整理位置的未托管软件"。
        目录里**含有** venv 的另打「含虚拟环境」标记（`~/Service` 的两个条目都是这种形态），
        但归类仍走上面的顺序。
    - **白名单 + 有界**：只扫 `~/Software` `~/Service` `~/Applications` `~/apps` `~/opt` `/opt`
      （一层子目录）、`~/.local/bin` `~/bin`（顶层可执行/链接）、`~/Downloads` `~/Desktop`
      等的 `*.AppImage`、以及 `~/flutter-sdk` `~/Android` `~/SDK` `~/STM32Cube*`
      这类"根本身即软件"。
      **绝不递归全盘**；跳过隐藏项；每根上限 300 项 / 遍历 1000 条，超限**明确告警**。
      `SYSMGR_UNMANAGED_ROOTS` 可整体替换根集合。同一路径的多个规格对外**按路径合并**
      （`kind` 形如 `dir+appimage`），否则界面重复显示。
    - **只落三样**：`verdict`（`keep`/`cleanup`，NULL = 未确认）、`note`、`project_id`。
      路径 / 版本 / 入口 / 是否在跑全部**实时推导**。`upsertRecord()` 在三项全空时
      **直接删行** → 于是"撤销确认"就是"行消失"，不需要 `unknown` 这种值。
      迁移 `004_unmanaged.sql`，**schemaVersion → 4**。自然键 = 绝对路径，
      与 `port_claim`/`desktop` 同一挂靠表模式。
    - **sysmgr 不替你删文件**：`cleanup` 只是"我确认这是残留"的记录，**不是删除指令**。
      删用户数据不可逆，判断力在用户手上（与可逆的 systemd 单元不是同一风险等级）。
    - **三个实测坑**：① `pacman -Qo` 对**目录**打印**带尾斜杠**的路径
      （`/opt/google/ is owned by …`），不归一化会把 17 个 AUR 目录全判成未托管
      （修在 `apps/model.ts` 的 `parsePacmanOwners()`）；② "正在运行"只看
      `/proc/<pid>/exe` 会漏掉**解释型软件**（sysmgr 自己是 `exe=/usr/bin/node`），
      必须连 `cwd` 一起看——敢用 `cwd` 是因为输入集合本来就只是**持有监听端口的进程**；
      ③ 占用空间**按需**（`GET …/item?size=1`），`du` 在 `~/flutter-sdk` 上要几秒，
      不能塞进每次扫描。
    - **版本只从清单/文件名推**（`resources/app/package.json`、AppImage 文件名），
      ⛔ **绝不执行 `<bin> --version`**（等于运行未知二进制）；推不出就显示"推不出来"。
    - **源码启发式是弱信号**：本机 6 个源码目录只认出 3 个（recall 3/6），
      且 `~/flutter-sdk` 因自带 `.git` 被误标。所以只用来提示与排序，
      **「登记为项目」按钮对所有目录候选开放**——登记写 `project` 表（与 ports 的
      "采纳项目建议"同一条路径），登记后立即归类为 `project` 并退出未托管清单。
    - **core 的一处演进**：`Module.summary` 签名改为 `summary(db)`、`Registry.overview(db)`、
      `/api/overview` 传 `ctx.db` —— 让概览里的数字**能带上用户知识**，与模块页一致
      （此前"未托管"概览 29 / 模块页 28，差的是 `~/Projects/sysmgr` 这个项目没有 db 可比）。
    - 详见 `docs/unmanaged.md`。

21. **仓库搬家：`~/Software/sysmgr` → `~/Projects/sysmgr`（2026-10-16）**：用户把仓库移到
    `~/Projects/` 下（那里才是项目该待的地方）。影响面很小，因为**应用本身与位置无关**：
    - `core/config.ts` 用 `import.meta.url` 推出 `projectRoot` / `webRoot` / `migrationsDir`，
      代码里**没有**硬编码路径；部署单元用 systemd 的 `%h` 变量，`install-agent.sh` 用
      `BASH_SOURCE` 自推 `project_root`。数据库在 `~/.local/share/sysmgr/`（XDG 数据目录），
      **完全不受搬家影响**。
    - **实际要改的三处**：① `deploy/sysmgr.service` 的 `Documentation` / `WorkingDirectory` /
      `ExecStart`（改完要同步安装到 `~/.config/systemd/user/` + `daemon-reload` + 重启，
      否则**下次重启就起不来** —— 旧路径已经不存在了）；② `project` 表里 `sysmgr` 那行的
      `path`（走 `PUT /api/projects/1`，**会校验目录存在**）；③ 文档里的路径。
    - **一条意外收获**：搬完之后 `unmanaged` 的 `project` 归类从 1 变 **0** —— 因为
      `~/Projects` **不在扫描白名单里**（按设计，项目位置归 `projects` 模块）。
      候选总数 56 → 55，而"未托管"仍是 **28**（它本来就被算作项目、不计入未托管）。
      这是那条边界在现实里的**活证据**：**放到哪，决定了它归谁管。**

22. **模型归位 + 环境去重（2026-10-16）**：用户提了三件事，落成两条新政策，外加一次实测。
    - **`~/Service` 进未托管白名单**（细节已并入决策 20 正文）：它与 `~/Software` 是同一类
      （未托管软件），只差**消费者是谁**。加它之前先补了 `venv` 这条归类 —— 目录**本身**
      是虚拟环境（顶层 `pyvenv.cfg`，名字不限、**隐藏项也算**，最常见的正是 `.venv`）→
      `kind=venv`；目录里**含有** venv 的另打「含虚拟环境」标记。理由：venv 的入口脚本与
      shebang 写死了绝对路径，**搬动即坏**，所以"移到 `~/Software` 去"对它永远不是答案。
      上线后候选 55 → **57**、未托管 28 → **30**（新增两条就是 `~/Service/funasr` 5.9G 与
      `~/Service/faster-whisper` 436M，都打「含虚拟环境」）。测试 135 → **137**。
    - **`~/models` = 第五个分类：模型 / 数据**（新文件 `~/models/README.md`，与另四份互为配套）。
      判据：**"跑起来的软件" vs "喂给软件的素材"** —— 素材在这儿；它既不是软件、也不是派生物
      （删了要**重下**）。结构是**一个根、按"下载它的工具"分格**，靠环境变量指过来，**不按
      模型名重排内部**（`blobs+snapshots+refs` 是 HF/ModelScope 自己的账本，动它工具下次就乱）：
      `HF_HOME=~/models/huggingface`、`MODELSCOPE_CACHE=~/models/modelscope`、`raw/` 放手下的权重。
      - 两个作用域都写：`~/.bashrc`（终端）+ `~/.config/environment.d/10-models.conf`（服务/GUI）。
        这是本仓库已知**唯一一处"同一事实写两遍"**，README 里专门点明"改一处就要改另一处"。
      - 迁移全是同盘改名（秒完成）：`~/.cache/huggingface` 5.2G、`~/.cache/modelscope` 901M、
        根下那颗 `.gguf` 3.1G → `raw/`；删掉 44K 旧 `cache_dir` 残渣。**`~/.cache` 37G → 31G**
        （再清掉 4.8G pip 下载缓存之后是 **26G**，见本节最后一条）。
      - 用**真 venv** 验证过 HF 认新位置（`scan_cache_dir()` 扫到 3 个仓库）；
        `MODELSCOPE_CACHE` 这个变量名是从 modelscope 源码里读出来的，不是猜的。
      - 意外发现：HF 里那两个 12K 条目是**下到一半就停了的空壳**，HF 自己都不算它们是有效仓库。
      - **没动** `~/.qoder-cn/.models`（某工具的私有位置，没有环境变量可指）。
    - **venv 去重：先量后动，结论和预期相反。** 用户原本选"用 uv 重建那 4 个环境"，
      量完后两条路**省的是同一个数**，代价却差一个数量级：
      - 4 个 venv（asr / minimind / vllm_env / funasr，24.9 GiB / 180,813 文件）里，
        内容 + 权限位都相同的重复**上限只有 4.79 GiB** —— 因为四个环境钉的版本本就不同
        （cu124 / cu130 / cu132；cublas 13.1.1.3 vs 13.4.0.1…）。**重建也只能省这么多。**
      - 3 个 venv 本来就是 **uv 建的**（`pyvenv.cfg` 里 `uv = 0.12.19` / `0.12.3`，用 uv 自己的
        Python 3.13），只有 `vllm_env` 是普通 `python -m venv`（py3.14）。但 `~/.cache/uv` 只剩
        **24M** —— **缓存被清过**，硬链接去重的效果就是这么丢的。
      - **uv 读不到 pip 的 `http-v2`**（那 4.8G 是走清华源下的），所以"重建"要**重下约 20 GiB**
        去换同一个 4.79 GiB。**结论：重建 ≠ 省空间，重建 = 可复现。**
      - **真缺口**：那 3 个 uv venv **原先没有任何清单，损坏即无法重建**。已从
        `*.dist-info/METADATA` 反推出 4 份 `requirements.lock.txt`（asr 64 / minimind 143 /
        vllm 200 / funasr 120 个包），editable 与 git 装的按 `direct_url.json` 还原成
        `-e /path` 与 `git+…@<commit>`。**这个风险在动任何东西之前就解掉了。**
      - **实际执行**：新增 `tools/dedupe-hardlink.mjs`，**原地硬链接去重** —— 合并 **55,989 个
        文件 / 4.79 GiB**。先跑合成用例验过四条安全性质（真重复合并且 inode 相同、同大小异内容
        不合并、权限位不同不合并、符号链接跳过），落盘用 `link()` + `rename()` **原子替换**。
        事后核验：重跑干跑 **0 个**（已饱和）、抽样大文件 sha256 **全部 OK**、
        四个环境 `import torch` 全部 `cuda=True`、**真上 GPU 做了矩阵乘**、
        `vllm 0.31.0` / `funasr 1.4.1` / `modelscope 1.39.1` 仍可导入。
      - 顺手清掉 `~/.cache/pip/http-v2`（**4.8G** 纯下载缓存），保留 `wheels/` 里 9 个**编译产物**。
      - **合计**：`/` **92% → 90%**（386G → 376G 已用，可用 35G → **45G**）。
        反向操作需要把这 4.79G 复制回独立 inode（不是一键，但也不是不可逆）。

23. **storage 模块：磁盘 / 分区 / 挂载 / 目录占用（2026-10-16 夜班）**：新模块，**全只读、无表、无特权**。
    - **为什么必须存在**：`df` / `findmnt` 都**只看得见已挂载的文件系统**，未挂载的分区在它们眼里
      **一个字都没有**。本机 `nvme0n1` 上就有 **3 个空着的 ext4 分区（788.8 GiB）**，全靠 `lsblk` 才现形。
    - **它不做什么**：不猜磁盘健康度（SMART 要 root，且本机没装 `smartctl`）——**猜出来的数字比没有更坏**；
      不分区、不挂载（全只读，一个 `POST` 都没有）；**不落库**（没有任何"推不出来的用户知识"）。
    - **口径统一（踩过的坑）**：`findmnt` 自带 `USE%`，按 `used/size` 算；`df` 按 `used/(used+可用)` 算，
      差的就是 ext4 保留块。本机同一个 `/`：`df` **90%** vs `findmnt` **85%**。
      → 弃用 `USE%`，**自己按 df 口径重算**，与首页概览同一个数。
    - **未挂载分区只上报、不判断**：`stats.unmountedBytes` 本机 **1.87 TB**，但里面 **953 GiB 是 Windows 的 ntfs**
      —— 读成"有 1.87 TB 可用"就错得离谱。所以界面**按文件系统拆开摆事实**（ntfs 4 / ext4 3 / vfat 1 / 无 1），
      "哪块能动"留给人。
    - **`du` 的参数各有理由**：`-x`（不跨文件系统）、`-a -d1`（一层之内文件和子目录都给，避免漏掉孤零大文件）、
      `-0`（路径含空格也不切错）、`--`（形如 `-foo` 的路径不被当选项）、`-B1`（字节，避免 `GiB`/`GB` 打架）。
      **超时不是失败**：`du` 边跑边输出，60s 被杀时返回**已完成的部分**并标 `partial`（界面写明"数字只是下限"）；
      缺合计行时用一层子项相加当合计（一层子项互不重叠，**相加就是合计**）。
      **同一时刻只允许一次 `du`**（大目录几十秒，双开会把 I/O 叠成一坨）→ `409`。
    - **没改 `core/`**：三个命令的路径在**模块内**读环境变量（`SYSMGR_LSBLK` / `SYSMGR_FINDMNT` / `SYSMGR_DU`），
      成本是配置入口不统一，收益是**保住"加模块只改 `src/app.ts`"这条不变量**。
      若将来**第二个**模块也要自带外部命令，那时再一起收进 core。
    - 测试：`tests/storage.test.ts` **14 个**（总数 137 → **151**）。新增接口 `GET /api/storage/{disks,mounts,usage}`。
    - 同轮产出**一页家目录勘探**（`docs/storage-audit-2026-10-16.md`）：家目录 **285.2 GiB**，
      占 `/` 已用（376 GiB）的约 **76%**；前十名里**六个是工具/运行时的数据与缓存**
      （`Steam 34.0G`、`.gradle 14.8G`、`.config 10.6G`、`.cache 25.6G`、`.espressif 8.9G`、`.android 6.9G`）。
    - ⚠️ **一条通用教训**：`du` 的硬链接去重**按单次调用**算 —— 同一个 inode 在**同一次**调用里只算一次，
      分**两次**调用则各算一次。实测 `~/Projects` + `~/Software`：一次调用得 75G，分两次得 78G（**差 3 GiB**）。
      **不要把两次单独测出来的目录大小相加**；`storage` 的一层统计是**单次调用**，内部自洽。

24. **unmanaged-services 模块：`~/Service` 下的未托管服务（2026-10-17）**：新增模块，
    专门看"**systemd 不管、pacman 也不认识**、放在 `~/Service` 下的**常驻服务**"
    （数据库 / 推理引擎 / 后台核心这类，消费者是**别的程序**）。**全只读、只观察不启停**。
    - **边界是"消费者是谁"**：软件在这台机器上分三个格子（判据 = 真源在谁手里 / 消费者是谁）——
      `packages`（pacman 包）、`unmanaged`（`~/Software`，消费者是**人**）、
      **本模块（`~/Service`，消费者是别的程序）**。一句话：`~/Software` 是给人用的，
      `~/Service` 是给程序用的。
    - **`~/Service` 从 `unmanaged` 移交给了本模块**：在此之前它只是 `unmanaged` 的一个普通扫描根，
      被当成"另一个 `~/Software`"列出——但那样**问错了问题**：对软件问"留还是待清理"，
      对服务真正要知道的是"**怎么启动、在不在跑、听什么端口**"。所以 `unmanaged` 的
      `defaultRoots()` 删掉了 `~/Service`，改由本模块专门接管；两个模块**并列、互不 import**，
      只共享同一条边界定义。移交本身使候选与「未托管」各减 **2**：实测未托管 30 → **28**，
      候选 **68 → 66**（现测 66；比 2026-10-16 的 57 多出的那部分全来自 `~/.local/bin`
      工具链入口的增长（9 → 20），与本次移交无关）。
    - **只认证据、不认目录名**（延续 `unmanaged` 的教训）：**在跑吗** → 监听进程的
      `exe` **与 `cwd`** 现场判定（解释型服务如 `.venv/bin/python` 靠 `exe`、
      直接 `python x.py` 的靠 `cwd`）；**怎么启动** → 顶层脚本 / 可执行 / `package.json`
      的 scripts / compose 文件现场探测。两条都拿不到 → `unknown`（"没线索"），不硬猜。
    - **归类 `state`**：`running`（有进程）> `stopped`（探测到启动入口）> `unknown`（没线索）。
      入口分五类：`shell` / `python` / `npm` / `docker` / `exec`；`looksLikeLauncher` 是**弱提示**
      （只排序，不是结论）。⛔ **绝不执行任何东西**（不跑 `<bin> --version`、不解析脚本内容）。
    - **落库一样少**：稀疏挂靠表 `unmanaged_service(path → note / start_hint / project_id)`，
      只存推不出来的三样（用途 / **启动方式** / 归属）；**自动保持稀疏**（三列全空删行）。
      迁移 `005_unmanaged_service.sql`，**schemaVersion → 5**。自然键 = 服务目录绝对路径，
      与 `unmanaged`/`desktop`/`port_claim` 同一模式。
    - **为什么不启停服务**：`~/Service` 的启动方式千差万别（脚本 / venv / 容器 / 自定义参数），
      没有 `systemctl` 那样统一、可逆、有兜底的控制面。所以本模块**不声明任何 `requiresRoot`
      动作**、一个 `POST` 都只碰自己的 SQLite。真要让某服务常驻可启停，正确做法是**做成用户级
      systemd 单元**（那样还会出现在「服务与单元」页）——这与 `unmanaged` §6「不替你删文件」同源：
      **不可逆 / 不统一的动作，决定权留给人**。
    - **依赖方向**：`unmanaged-services → ports`（取监听进程）+ `unmanaged-services → projects`
      （同名提醒、校验归属存在性），比 `unmanaged → apps → ports → projects` 更浅，仍单向无环。
      没碰 `core/`（保住"加模块只改 `src/app.ts`"的不变量）。
    - 测试：`tests/unmanaged-services.test.ts` **21 个**（总数 151 → **172**）。
      新增接口 `GET /api/unmanaged-services/{inventory,item}` +
      `POST /api/unmanaged-services/associate` + `DELETE /api/unmanaged-services/record`。
      详见 `docs/unmanaged-services.md`。

25. **processes 模块：本机进程（2026-10-17）**：新增模块，回答"这台机器上**现在有哪些进程**、
   谁起了谁、吃多少 CPU / 内存"。**全只读、无表、无特权、不结束任何进程**。
   - **数据源是 `/proc`**（+ `/etc/passwd`）：清单来自数字目录名，状态 / 父 pid / CPU 时间 /
     线程 / 启动时刻来自 `stat`，属主 / 内存来自 `status`，命令行来自 `cmdline`；
     `exe` / `cwd` **只在点开详情时**读（列表不为 440 个进程做无谓的链接解析）；
     监听端口**复用 `ports` 模块**的 `ss` 快照。唯一的命令是 `getconf CLK_TCK`（本机 100，
     拿不到退回 100），且结果缓存。
   - **进程是短命的，所以连表都不建**（区别于所有"挂靠表"模块）：下一秒 pid 集合就变了，
     给进程加备注会挂到已消失的 pid 上。因此**连迁移都没有**（schema 仍停在第 5 版）。
     与 `docs/database.md` §1"系统状态实时查、用户知识才落库"一脉相承。
   - **CPU% 的坑（写进口径）**：`/proc/<pid>/stat` 只有**累计** CPU 时间，单次读取只能给
     **生命周期平均**（`已消耗 CPU 秒 ÷ 已运行秒 × 100`，同 `ps aux` 默认口径），
     **不是瞬时值**；多线程进程**可以 > 100%**（各线程加总，实测一个 node 进程 140%）。
     界面**如实标注**，不假装是瞬时采样。
   - **`stat` 的解析坑**：`comm` 可含空格 / 括号（`Web Content`、`(node) foo`），
     所以先按**最后一个 `)`** 切，不能 `split(" ")`。内存走 `status` 的 `VmRSS`
     （直接是 kB，**不必知道页大小**，比 `statm` 少一个假设）。启动时刻由 `uptime` 反推。
   - **界面是 master–detail**：**左栏列表 / 进程树**（可切换）、**右栏详情**，两栏各自内部
     滚动、高度按视口自适应 —— 点一行详情**就地出现在右栏**，**不必滚到页面底部**
     （初版详情堆在列表下方，最别扭，已改）。窄屏自动单栏且详情在上。列表可按
     CPU/内存/PID/名称/启动时间排序，搜 PID/名称/命令行/用户、按用户筛选、隐藏内核线程、
     只看本人；**进程树**筛选后保留"自己命中或后代命中"的节点；**详情**含说明（仅 PID 1
     `systemd` / PID 2 `kthreadd`，且 pid 与 comm 要同时对上）/ 命令行 / 工作目录 /
     可执行文件 / 监听端口 / 祖先链 / 直接子进程（pid 可点继续追）。一次拉全量、前端排序
     筛选，避免每次点一下都扫一遍 `/proc`。可选 3s 自动刷新（页面离开靠 `panel.isConnected`
     自检 / 清理钩子停止 —— `app.js` 无卸载钩子）。
     两栏之间的分隔线**可拖动**调右栏宽度（**双击复位**、`←`/`→` 微调、`Home` 复位），
     宽度记在 `localStorage`（键 `sysmgr.processes.detailWidth`），有上下限且不挤扁左栏。
   - **为什么不结束进程**：不可逆的写操作 + 非本人进程要特权，落进特权助手范围；
     与 `unmanaged`"不替你删文件"、`unmanaged-services`"不启停服务"同源 ——
     **不可逆 / 不统一的动作，决定权留给人**。所以本模块**零 `POST`、零 `requiresRoot`**。
   - **权限边界照实**：非本人进程的 `exe` / `cwd` 常为 `null`（本机 pid 1 就是），
     `hidepid=2` 时甚至看不到别人的 pid；不猜、不兜底。⚠️ 仍**不要**加挂载命名空间加固
     （同 `docs/security.md` §6.2 的红线）。
   - **依赖方向**：`processes → ports`（详情取监听进程），比 `ports` 更浅，仍单向无环。
     没碰 `core/`（保住"加模块只改 `src/app.ts`"的不变量）。
   - 测试：`tests/processes.test.ts` **19 个**（总数 172 → **191**）。
     新增接口 `GET /api/processes/{list,item}`。详见 `docs/processes.md`。
   - **本机实测**：一次 `listProcesses()` **~11ms / ~440 个进程**，其中约 **290 个是内核线程**
     （约三分之二 —— 界面默认标灰、可隐藏）；`clk_tck=100`。采样还捞到 **3 个僵尸**
     （speech-dispatcher 遗留），只占 pid 表项、不占 CPU/内存，**如实列出不报警**。

## 文件结构（现状）

```
~/Projects/sysmgr/
├── README.md                      说明 + 快速开始 + 新增模块指引
├── package.json  tsconfig.json  .gitignore  .editorconfig
├── tools/
│   ├── README.md                  运维小工具说明
│   └── dedupe-hardlink.mjs        内容相同即硬链接（默认 dry-run，--apply 才动手）
├── docs/
│   ├── architecture.md            分层、模块契约、数据流、新增模块步骤、路线图
│   ├── api.md                     Core + packages + services + projects + ports + apps + desktops + unmanaged + unmanaged-services + storage + processes 的 API 规范
│   ├── database.md                SQLite：存什么/表原型/schema/迁移
│   ├── ports.md                   端口登记：证据/结论分离、三态对账、推断
│   ├── apps.md                    应用聚合：主体 × 界面面、Exec 解析、归并、v1 零存储
│   ├── desktops.md                desktop 文件观察：原样清单、状态归类、原始内容
│   ├── services.md                systemd 单元：数据来源、写操作两条路径、特权助手
│   ├── unmanaged.md               pacman 之外的软件：白名单扫描、归类、只落判断
│   ├── unmanaged-services.md      ~/Service 下的未托管服务：边界、入口探测、运行态、只读观察
│   ├── storage.md                 磁盘/分区/挂载/目录占用：三条命令、df 口径、为什么无表
│   ├── processes.md               本机进程：/proc 口径、CPU% 的坑、只读不结束
│   ├── storage-audit-2026-10-16.md 家目录存储勘探（一次性快照 + 提案）
│   ├── python-nvidia.md           Python / CUDA 分层设计（驱动走 pacman、CUDA 走 pip wheel）
│   ├── security.md                权限模型、特权执行器（已实现）、威胁面
│   ├── night-shift-2026-10-17.md  夜班报告：自托管一夜做了什么（一次性文档）
│   └── dev-status.md              本文件
├── src/
│   ├── index.ts                   入口 → 打开库 + 迁移 + startServer({registry, db})
│   ├── app.ts                     组合根：createRegistry([packages, services, projects, ports, apps, desktops, unmanaged, unmanaged-services, storage, processes])
│   ├── core/
│   │   ├── config.ts  types.ts  router.ts  routes.ts  registry.ts
│   │   ├── context.ts（AppContext = registry + db）
│   │   ├── db.ts（openDatabase/migrate/userVersion/listTables）
│   │   ├── migrations/001_init.sql（project/tag/project_tag/port_claim/setting）
│   │   │               002_port_registry.sql（port_claim 扩展 + known_port 种子）
│   │   │               003_desktop.sql（desktop 挂靠表：启动项 → 项目）
│   │   │               004_unmanaged.sql（unmanaged 挂靠表：未托管软件 → 结论/用途/项目）
│   │   │               005_unmanaged_service.sql（unmanaged_service 挂靠表：未托管服务 → 用途/启动方式/项目）
│   │   ├── exec.ts（run/isSafeArg/isValidUnitName） format.ts  host.ts  fs.ts（只读目录浏览）
│   │   ├── privileged.ts（特权助手客户端：agentAvailable/callAgent）
│   │   ├── server.ts（HTTP + Host 校验 + 按方法分发 + JSON 体） static.ts
│   ├── modules/
│   │   ├── packages/{index.ts, routes.ts, model.ts, graph.ts（依赖图）, types.ts}
│   │   ├── services/{index.ts, routes.ts, model.ts（解析/查询）, control.ts（argv 单点构造）, types.ts}
│   │   ├── projects/{index.ts, routes.ts, store.ts（项目仓储）, types.ts}
│   │   ├── ports/{index.ts, routes.ts, model.ts, types.ts,
│   │   │              suggest.ts（推断） registry.ts（端口登记仓储） reconcile.ts（三态对账）}
│   │   ├── apps/{index.ts, routes.ts, model.ts（聚合/包归属）, store.ts（desktop 指派仓储）, types.ts,
│   │   │         desktop.ts（枚举 .desktop + 解析 Exec）}
│   │   ├── desktops/{index.ts, routes.ts, model.ts（状态归类/组装）, types.ts}
│   │   │            —— .desktop 文件观察（复用 apps/desktop.ts，无表）
│   │   ├── unmanaged/{index.ts, routes.ts, scan.ts（白名单扫描/归类）, model.ts（证据推导/归类）,
│   │   │              store.ts（稀疏判断表仓储）, types.ts}
│   │   ├── unmanaged-services/{index.ts, routes.ts, scan.ts（扫描/入口探测）, model.ts（运行态/组装）,
│   │   │              store.ts（稀疏挂靠表仓储）, types.ts}
│   │   ├── storage/{index.ts, routes.ts, model.ts（lsblk/findmnt/du 解析；无表）, types.ts}
│   │   └── processes/{index.ts, routes.ts, model.ts（/proc 解析；无表）, types.ts}
│   └── helper/{README.md, actions.ts（动作白名单+argv）, agent.ts（root socket 服务）}
├── web/
│   ├── index.html  app.js（导航+视图动态 import） lib.js（api/apiSend/el/…） styles.css
│   └── modules/{overview.js, packages.js, packages.css, packages-graph.js（SVG 渲染）,
│                 services.js, services.css,
│                 projects.js, projects.css, ports.js, ports.css,
│                 apps.js, apps.css, desktops.js, desktops.css,
│                 unmanaged.js, unmanaged.css,
│                 unmanaged-services.js, unmanaged-services.css,
│                 storage.js, storage.css,
│                 processes.js, processes.css}
├── tests/{core.test.ts, db.test.ts, fs.test.ts, packages.test.ts, packages-graph.test.ts,
│          services.test.ts, helper-agent.test.ts（助手端到端）,
│          ports.test.ts, ports-registry.test.ts, projects.test.ts, apps.test.ts, desktops.test.ts,
│          unmanaged.test.ts, unmanaged-services.test.ts, storage.test.ts, processes.test.ts}
└── deploy/{sysmgr.service（用户级）, sysmgr-agent.socket.in, sysmgr-agent.service.in,
            install-agent.sh（root 助手安装）}
```

## 现有能力（实时查询 + 本机登记 + 首个写操作）

Core：`GET /api/health` · `/api/modules` · `/api/host` · `/api/overview` · `/api/db` · `/api/fs/dirs`
packages：`/api/packages/installed|search|updates|orphans|foreign|cache|info/:name`
　　　　　`/api/packages/graph?name=…&depth=&direction=`（邻域）· `/api/packages/graph/overview`（全系统聚合）
services：`GET /api/services/units` · `/api/services/unit/:unit` · `/api/services/timers` ·
`/api/services/boot` · `/api/services/logs` · **`POST /api/services/action`（启停/启禁用/重置失败）**
projects：`GET /api/projects` · `GET /api/projects/:id` · `POST /api/projects` ·
`PUT /api/projects/:id` · `DELETE /api/projects/:id`
ports：`GET /api/ports/listening` · `GET /api/ports/registry` · `GET /api/ports/known` ·
`POST /api/ports/claim` · `POST /api/ports/associate` · `DELETE /api/ports/claim/:protocol/:port`
apps：`GET /api/apps`（`?hidden=1` 附带无菜单项条目）· `POST /api/apps/assign`（指派启动项 → 项目）
desktops：`GET /api/desktops`（.desktop 原样清单 + 状态/原因）· `GET /api/desktops/content?path=…`（原始内容）
unmanaged：`GET /api/unmanaged/inventory`（实时扫描+归类）· `GET /api/unmanaged/item?path=…[&size=1]` ·
`POST /api/unmanaged/verdict`（保留/待清理/撤销）· `POST /api/unmanaged/associate`（用途/归属）·
`POST /api/unmanaged/register-project`（登记为项目）· `DELETE /api/unmanaged/record?path=…`
unmanaged-services：`GET /api/unmanaged-services/inventory`（实时扫描+运行态判定）·
`GET /api/unmanaged-services/item?path=…[&size=1]` ·
`POST /api/unmanaged-services/associate`（用途/启动方式/归属）· `DELETE /api/unmanaged-services/record?path=…`
storage：`GET /api/storage/disks`（**含 df 看不见的未挂载分区**）· `GET /api/storage/mounts`（用量，df 口径）·
`GET /api/storage/usage?path=…[&limit=]`（一层目录占用，**慢**、同一时刻一次、超时给部分结果）
processes：`GET /api/processes/list`（全机进程 + 统计 + 排行榜）·
`GET /api/processes/item?pid=…`（详情：exe/cwd/监听端口/祖先/子进程）

> 服务器按 **`(method, path)` 分发**：读用 GET，写用 POST/DELETE。
> 写操作分两类：**改本机 SQLite**（projects/ports/apps/unmanaged 的登记，无需特权）；
> **控制系统**（services 的 system 范围，经 root 助手 —— user 范围则免 root 直接执行）。

## 运行与验证

```bash
cd ~/Projects/sysmgr
node src/index.ts                 # 启动（自动建库+迁移），访问 http://127.0.0.1:5180
node --test tests/                # 单测（无需安装依赖）
pnpm install && pnpm typecheck    # 可选：类型检查

# 数据库默认在 ~/.local/share/sysmgr/sysmgr.db，可用 SYSMGR_DB 覆盖

# 已装为常驻用户服务：
systemctl --user status  sysmgr.service
systemctl --user restart sysmgr.service
journalctl --user -u sysmgr -f

# 特权助手（root，仅 system 范围写操作需要；未装则那些按钮置灰）
sudo bash deploy/install-agent.sh      # 安装（socket 激活）
systemctl status sysmgr-agent.socket   # 状态
journalctl -u sysmgr-agent -f          # 助手日志
```

## 下一步（待办）

> 排序原则（2026-10-16 起）：**优先做功能与数据**；安全/鉴权/保密类一律不做
> （见决策 10）。

- [x] 新增 `ports` 模块（验证插件契约：core 未改动）。
- [x] **持久化地基**：`node:sqlite` + 纯 SQL 迁移 + 首批领域最小集表
      （`project`/`tag`/`project_tag`/`port_claim`/`setting`）+ `GET /api/db`。
- [x] **安装为日常服务**：systemd 用户服务 `enable --now` + linger。
- [x] **端口登记（当前重点，已完成第一版）**：`known_port` 种子 + `port_claim` 扩展；
  `suggest.ts` 推断 + `reconcile.ts` 三态对账；`POST/DELETE /api/ports/claim`；
  前端三态表 + 编辑对话框。core 演进为**按方法分发 + JSON 体**。
- [x] **项目管理模块（已完成第一版）**：`projects` 模块（CRUD）+ `POST /api/ports/associate`
  （只改归属不动用途）+ 前端项目卡片（已关联 / 建议关联 / 手动关联）。
  项目仓储移入 `projects/store.ts`，确立 `ports → projects` **单向依赖**。
- [x] **项目「导入」**：core 只读目录浏览 `GET /api/fs/dirs` + 前端目录浏览器
  （选定目录 → 以目录名预填项目名）。
- [x] **应用模块（apps，第一版）**：`GET /api/apps` 实时聚合（desktop 枚举 + `pacman -Qo`
  批量归属 + 项目匹配 + 端口归并，按**命令**归并）；前端应用表 + 过滤（只看 Web/无主/运行中、
  显示无菜单项）。ports 的进程增加 `exe`。
- [x] **应用归属（apps v1.5）**：稀疏挂靠表 `desktop(path → project_id)` + `POST /api/apps/assign`
  + 前端「指派」下拉。手工指派优先于 exe 推导（迁移 003，schemaVersion 3）。
- [x] **desktop 文件观察（desktops 模块）**：`GET /api/desktops`（原样清单 + 状态/原因 +
  包归属 + 归属应用）· `GET /api/desktops/content`（原始文件内容，限已枚举文件）；
  前端表格 + 过滤 + 原始内容对话框。`inspectDesktopEntry` 非有损重构，`apps` 行为不变。
- [x] **包依赖图（packages 模块）**：可调参数的**子图探索器**
  （`GET /api/packages/graph`：中心 / 方向 / 深度 / `excludeRoot` / `minDegree` / `limit`）
  + `GET /api/packages/graph/overview`（统计 + 枢纽排行 + 骨架）；
  纯手写 SVG（分层 + Barnes-Hut 力导向 + 缩放平移），零依赖；
  `pacman -Qi` 全量 ~0.19s 实时算、不落库。
- [x] **services 模块（含第一个写操作）**：`GET /api/services/{units,unit/:unit,timers,boot,logs}`；
  `POST /api/services/action`（start/stop/restart/reload/enable/disable/reset-failed）。
  **user 范围免 root 直接执行，system 范围经 root 助手**。
- [x] **特权执行器（Phase 2 落地，仅 services 的 system 范围）**：`src/helper/`
  （白名单动作表 + root socket 服务）+ `src/core/privileged.ts`（客户端）+
  `deploy/sysmgr-agent.{socket,service}.in` + `install-agent.sh`。socket 激活 + 空闲退出、
  全局串行化、参数两侧各校验一次；端到端测试 `tests/helper-agent.test.ts`。
- [ ] **安装特权助手**（尚未执行）：`sudo bash ~/Projects/sysmgr/deploy/install-agent.sh`
      —— 在此之前 system 范围写操作返回 503（界面按钮置灰），其余功能不受影响。
- [x] **unmanaged 模块（pacman 之外的软件）**：白名单 + 有界的实时扫描（只列一层，绝不递归），
  现场归类（`pacman -Qo` → 项目最长前缀 → 链接目标 → 全是链接）；
  稀疏挂靠表 `unmanaged(path → verdict/note/project_id)`（迁移 004，schemaVersion 4）；
  `GET inventory|item` + `POST verdict|associate|register-project` + `DELETE record`；
  前端卡片/筛选/搜索/详情对话框（**大小按需**）+「登记为项目」。
  **sysmgr 不替你删文件**（`cleanup` 只是记录）。详见决策 20 与 `docs/unmanaged.md`。
- [x] **storage 模块（磁盘 / 分区 / 挂载 / 目录占用，2026-10-16 夜班）**：全只读、**无表、无特权**。
  `lsblk`（**含 `df` 看不见的未挂载分区**）+ `findmnt`（用量按 **df 口径**重算，不用它自带的 `USE%`）
  + `du`（目录占用：**按需**、只一层、**不跨文件系统**、超时给**部分结果**、同一时刻**只允许一次**）。
  `GET /api/storage/{disks,mounts,usage}`；首页概览贡献「根分区」「未挂载分区」两张卡片。
  **没碰 `core/`**（三个命令路径在模块内读 `SYSMGR_LSBLK`/`SYSMGR_FINDMNT`/`SYSMGR_DU`，
  以保住"加模块只改 `src/app.ts`"这条不变量）。详见决策 23 与 `docs/storage.md`。
  同轮产出一页实际勘探：[`docs/storage-audit-2026-10-16.md`](storage-audit-2026-10-16.md)。
- [x] **unmanaged-services 模块（`~/Service` 下的未托管服务，2026-10-17）**：**全只读、只观察不启停**。
  扫描 `~/Service` 一层；**怎么启动**（脚本 / 可执行 / npm scripts / compose）、**在不在跑**
  （监听进程 `exe`+`cwd`）、**听什么端口**（`ss`）、以及 venv / 配置 / 依赖清单全部实时推导；
  归类 `running` / `stopped` / `unknown`。稀疏挂靠表 `unmanaged_service`
  （`note` / `start_hint` / `project_id`，迁移 005，schemaVersion 5）；
  `GET inventory|item` + `POST associate` + `DELETE record`；前端服务表 + 状态筛选 + 详情对话框
  （**大小按需**）。`~/Service` 已从 `unmanaged` 白名单**移交**本模块。详见决策 24 与 `docs/unmanaged-services.md`。
- [ ] 端到端体验打磨：本地开浏览器实际点一遍（登记/编辑/删除、过滤、建议采纳、项目关联、
      应用指派、依赖图、**服务启停**、**未托管软件**）。
- [ ] 可选：`unmanaged` 的 `~/Projects`、`~/Codes` 等位置**不**入白名单（那里归 `projects`）；
      当前也未读 `flatpak list` / `pipx list` / `npm ls -g` 自己的清单（靠 `~/.local/bin`
      的链接目标反推，本机够用）。
- [ ] 可选：把 `packages.*`（install/remove/upgrade/clean-cache）与 `ports.kill`
      接到同一套助手白名单（棘轮测试已为它们登记待办）。
- [ ] 可选：`package` / `unit` 备注表（同一挂靠模式，回答"这个单元是干什么的"）。
- [ ] 可选：被指派的 GUI 应用**是否继承项目端口**（当前「继承」，见决策 15；如需改为「不继承」是一行）。
- [ ] 可选：端口占用**历史/漂移**（append-only 事件表）。
- [ ] 可选：项目**标签**（`tag` / `project_tag` 表已就绪但未接界面）。
- [x] `pnpm install` 后过一遍 `tsc --noEmit`（已通过，0 错误）。
- [x] `git init`（**2026-10-16 夜班执行**）：`main` 存开工前基线，后续改动走
      `night/2026-10-17` 分支，一条一提交。见 `docs/night-shift-2026-10-17.md`。
- [ ] Phase 3：新增更多只读模块（storage ✅ / unmanaged-services ✅ 已完成 / network / journal / hardware —— 按痛点排序）。
- [ ] （远期，非当前）web 终端：能力大，届时再评估。

## 关联上下文

- 本项目由"**系统与包卫生**"话题演进而来。同轮产出 `~/sys-hygiene-tier1.sh`
  （用法 `sudo bash ~/sys-hygiene-tier1.sh`）：关闭 makepkg `debug`、装 `pacman-contrib`、
  清 `-debug` 包、限 journal、`paccache -rk2`。
  **✅ 已于 2026-10-16 13:28 执行**（`/etc` 改动的备份为 `.bak.20261016-132828`），逐项复核：
  ① `/etc/makepkg.conf` 的 `OPTIONS` 现为 `… purge !debug lto`（以后不再产 `-debug` 包）；
  ② `pacman-contrib 1.13.1-1` 已装，`paccache`/`checkupdates`/`pacdiff` 三个工具就位
  （此前缺 `checkupdates`/`pacdiff`）；
  ③ `-debug` 包**清零**（现存 **1366** 包，此前记录 1383）；
  ④ `journald` 写入 `SystemMaxUse=500M`，占用 **~1.2G → 467M**；
  ⑤ `paccache -rk2` 报 **"no candidate packages found"** —— 缓存**本就已是"每包留 2 版"**
  （2868 文件 / 1366 包），所以 5.6G 没缩是**正确结果**，不是没生效。
  想再压只有两档：`paccache -rk1`（dry-run ≈ −527 MiB）、`paccache -ruk0`（仅已卸载包的缓存，
  本机 ≈ 77 KiB，几乎没有）。
- **磁盘一个大发现（2026-10-16）**：`nvme0n1` 上还有 **3 个未挂载的 ext4 分区** ——
  `p2 282.6G` / `p3 297.5G` / `p4 208.7G`，合计 **788.8G**；而 `/etc/fstab` 里只有 `/` 和
  `/boot/EFI`，也就是说它们**开机什么也不挂**。同一块盘上 `/` 已 90% 满 —— 所以"大文件
  该放哪"的答案不是在家目录里挑子目录，而是**在这块盘上分出数据区**。
  探它们里面是什么**需要 root**（本机 `sudo -n` 不可用），属**待办**。
  用户这轮的选择是"**先留在 `~`，只做定义和环境变量**"，所以 `~/models` 暂仍在 `/` 上；
  将来要立数据盘，那一步就是入口。
- 系统现状（2026-10-16）：Arch 滚动；根分区 **90%** 已用（`376G/440G`，可用 **45G** —— 已含
  tier1、当天目录整理、模型归位与 venv 去重）；**两块 NVMe**（nvme0n1 为 Linux、nvme1n1 为 Windows 双系统全 NTFS）；
  systemd 544 单元文件 / 191 用户单元文件（已加载的单元 501 / 374）；**1366 包** / 17 孤儿 / 36 外部；**无防火墙、无快照**；
  桌面 niri（Wayland）。
- 旧名 `pkgmgr` 已弃用；其内容全部迁入 `modules/packages/`。
- **夜班产物（2026-10-17，分支 `night/2026-10-17`，基线 `main@65d76ab`）**：详见
  `docs/night-shift-2026-10-17.md`。一句话：新增只读 `storage` 模块（+14 测试，137→151）+
  文档漂移审计（7 份文档 + 2 处代码注释）+ 家目录勘探 + Python/CUDA 分层设计；
  **运行中的服务整晚未重启**（新模块需 `systemctl --user restart sysmgr.service` 才生效）。
- **Python / CUDA 分层的结论（2026-10-16 夜班，详见 [python-nvidia.md](python-nvidia.md)）**：
  驱动归 pacman（`nvidia-open-dkms 615.78.08`），**CUDA 运行时归 pip wheel**（本机**没有**系统
  CUDA toolkit、PATH 无 `nvcc`）—— 这不是将就，是"四个环境分别要 12.4/13.0/13.2 而系统级只能装一个"
  挤出来的唯一形状。**去重天花板由"torch+CUDA 组合是否一致"决定**：`asr`(cu130) 与 `vllm`(cu130)
  的 nvidia wheel 版本号一字不差 → 4.79 GiB 就是它俩；`minimind`(cu132) 与 `funasr`(cu124)
  **一个字节都共享不了**。想在省空间上再走一步，**只有"统一版本组合"这一条路**（提案 A，需逐个验证兼容性）。
- **两个统一口径的教训（2026-10-16 夜班）**：
  ① 磁盘用量**只认 df 口径**（`used/(used+可用)`）—— `findmnt` 自带的 `USE%` 按 `size` 算，
     本机同一个 `/` 报 85% vs df 的 90%，差的是 ext4 保留块（已写进 storage 模块与 `docs/storage.md`）；
  ② `du` 的**硬链接去重按单次调用**算 —— 两次单独测出来的目录大小**不能相加**
     （实测 `~/Projects`+`~/Software`：一次调用 75G，分两次 78G，差 3 GiB）。
