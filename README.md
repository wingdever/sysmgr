# sysmgr

Arch Linux 的 **系统管理 Web 控制台**：核心（core）+ 插件式功能模块。

> **定位**：不是包管理器，而是整个系统的管理界面。对标 Cockpit / Webmin / YaST 的思路，
> 但按你的机器与习惯量身定制。系统状态一律**实时查询**，只有**你自己的知识**
> （如"每个端口服务于什么功能"）持久化到本机 SQLite。
> 模块：`packages`（包管理 + 依赖图）、`services`（systemd 单元：状态/定时器/启动耗时/
> 日志，**含启停**）、`projects`（项目 + 端口归属 + 目录导入）、`ports`（端口 + 用途登记）、
> `apps`（应用聚合视图：desktop 启动项 + 带端口的项目，可指派归属）、
> `desktops`（.desktop 文件观察：全部条目 + 为何未进应用）、
> `unmanaged`（pacman 之外的软件）、
> `unmanaged-services`（`~/Service` 下 systemd 不管的常驻服务：怎么启动 / 在不在跑 / 听什么端口）、
> `storage`（磁盘 / 分区 / **未挂载分区** / 挂载点 / 目录占用）、
> `processes`（本机进程：谁在跑 / 吃多少 CPU·内存 / 父子关系；只读观察）、
> `network`（服务器网络事实：监听暴露面、nft/ufw、nginx/TLS、放行登记、接口流量与连接字节、流量历史与抓包）、
> `security`（服务器安全事实：sshd 配置、凭据权限、登录摘要、更新、失败单元、敏感变更）、
> `proposals`（高危动作提议：多方意见、设备签名决定、助手验签后受控执行）、
> `filewatch`（文件系统变更时间线：定期元数据/小文件哈希快照 + 差分，记录增删改）、
> `memory`（内存检查：meminfo 细分、PSI 压力、Swap、Top 进程与历史曲线）、
> `resources`（资源热点：按单元/进程聚合 CPU·内存·端口，热点应用推给 CodeBuddy 写识别文档与处理建议）。

## 快速开始

前置：Node ≥ 22.6（本机为 Node 26，原生支持 TypeScript，无需构建）。

```bash
cd ~/Projects/sysmgr
node src/index.ts          # 或 npm start
# 打开 http://127.0.0.1:5180
```

可选（类型检查 / 单测，需一次联网安装开发依赖）：

```bash
pnpm install               # 或 npm install
pnpm typecheck             # tsc --noEmit
pnpm test                  # node --test（原生 TS，无需安装也能跑）
```

后台常驻（systemd **用户**服务；本机已安装并启用）：

```bash
mkdir -p ~/.config/systemd/user
cp deploy/sysmgr.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now sysmgr.service
loginctl enable-linger "$USER"        # 登出后仍常驻

systemctl --user status sysmgr.service
journalctl --user -u sysmgr -f
```

> ⚠️ 不要给该服务添加**挂载命名空间类**加固（`PrivateTmp`/`ProtectSystem`/
> `ProtectHome`/`ReadWritePaths`/`ProtectKernel*`/`ProtectControlGroups`）——
> 会让 `ss -p` 丢失进程归属，废掉 `ports` 模块。原因见
> [docs/security.md §6.2](docs/security.md)。

可选——**特权助手**（只有"启停系统服务"这类需要 root 的写操作才用到它）：

```bash
sudo bash deploy/install-agent.sh     # root 的 socket 激活服务，平时无常驻进程
```

> 不装也能用：读功能全部正常；`services` 的**用户级**单元启停**免 root** 直接可用
> （sysmgr 自己就是用户级服务）；只有**系统级**单元的按钮会置灰并提示这条命令。
> 详见 [docs/services.md](docs/services.md)。

## 架构一览

```
core/          与子系统无关的地基：服务器、路由、模块注册、安全执行、主机信息、SQLite 持久化
modules/       功能模块（插件）
  packages/    包管理（含依赖图）
  services/    systemd 单元（观察 + 启停；含"如何调用 systemctl"的 argv 单点构造）
  projects/    项目登记 + 端口归属（领域实体）
  ports/       监听端口与占用进程（单向依赖 projects）
  apps/        应用聚合视图（desktop + 端口；仅一张挂靠表，单向依赖 ports）
  desktops/    .desktop 文件观察（全部条目 + 为何未进应用；无表，复用 apps 证据层）
  unmanaged/   pacman 之外的软件（白名单有界扫描；只落"保留/待清理/用途/归属"四样）
  unmanaged-services/  ~/Service 下未托管服务（怎么启动 / 在不在跑 / 听什么端口；只读观察）
  storage/     磁盘/分区/挂载/目录占用（全只读；含 df 看不见的**未挂载分区**；无表）
  processes/   本机进程（列表 / 进程树 / 详情；只读观察，无表）
  network/     服务器网络事实（监听暴露面 / 防火墙 / nginx 与 TLS；放行登记表 exposure_allow）
  security/    服务器安全事实（sshd / 凭据权限元数据 / 登录摘要 / 更新 / 敏感变更；只读，无表）
  proposals/   高危动作提议（动作分级 catalog / 提议与意见表 / 设备签名决定 / 确定性候选）
  filewatch/   文件系统变更时间线（watch_root / fs_entry / fs_change / fs_scan 表 + 定时快照差分）
  memory/      内存检查（/proc/meminfo、PSI、Swap、Top 进程；memory_sample 历史表）
  resources/   资源热点（按 systemd 单元/进程聚合 CPU·内存·端口；resource_audit 表 + 推给 CodeBuddy 写审计文档）
  cli.ts       sysmgr-ctl：HTTP API 的薄 CLI（facts / candidates / auto / allow / traffic-history / capture(s) / memory / heavy / audit(s) / filewatch / proposals）
  mcp.ts       stdio MCP 薄壳（把同一 HTTP API 包成 MCP 工具，供 agent 挂载）
helper/        特权执行器（root；unix socket + 白名单动作，socket 激活、空闲退出）
web/           前端外壳 + 各模块视图（/modules/<id>.js，自带 <id>.css）
```

持久化用 **SQLite**（Node 内置 `node:sqlite`，零依赖），只存 sysmgr 自己的
领域数据（用户意图/注解/关系/历史），系统状态一律实时查询。
详见 [docs/database.md](docs/database.md)。

MVC 映射：

| 层 | 位置 |
|---|---|
| Model | `core/`（基础设施）+ `modules/<id>/model.ts`（领域逻辑） |
| Controller | `core/routes.ts` + `modules/<id>/routes.ts` |
| View | `web/`（外壳 `app.js` + 各模块视图 `web/modules/<id>.js`） |
| Execution | `src/helper/`（root；Web 服务经 `core/privileged.ts` 调用） |

## 目录结构

```
sysmgr/
├── src/
│   ├── index.ts              入口
│   ├── app.ts                组合根：装配 core + 模块
│   ├── core/
│   │   ├── config.ts         配置（host/port/pacman/webRoot/dbPath）
│   │   ├── types.ts          Route / Module / ActionSpec / HostStats
│   │   ├── router.ts         路径模板匹配
│   │   ├── routes.ts         core 级路由（health/modules/host/overview/db）
│   │   ├── registry.ts       模块注册表
│   │   ├── context.ts        AppContext（registry + db）
│   │   ├── db.ts             SQLite 打开与迁移（node:sqlite）
│   │   ├── migrations/       纯 SQL 迁移（001_init.sql …）
│   │   ├── exec.ts           安全子进程（argv、无 shell）+ 输入白名单校验
│   │   ├── format.ts         体积格式化/解析
│   │   ├── host.ts           主机概览（OS/CPU/内存/磁盘）
│   │   ├── fs.ts             只读目录浏览（供"选择路径"界面，如项目导入）
│   │   ├── privileged.ts     特权助手客户端（agentAvailable/callAgent）
│   │   ├── server.ts         HTTP 服务器装配与分发
│   │   └── static.ts         静态资源服务（web/）
│   ├── modules/
│   │   ├── packages/         模块：包管理（含依赖图）
│   │   │   └── index.ts / routes.ts / model.ts / graph.ts（依赖图）/ types.ts
│   │   ├── services/         模块：systemd 单元（观察 + 启停）
│   │   │   └── index.ts / routes.ts / model.ts（解析/查询）/ control.ts（argv 单点构造）/ types.ts
│   │   ├── projects/         模块：项目登记（领域实体，被 ports 单向依赖）
│   │   │   └── index.ts / routes.ts / store.ts（项目仓储）/ types.ts
│   │   ├── ports/            模块：端口（含登记/对账）
│   │   │   └── index.ts / routes.ts / model.ts / types.ts
│   │   │       suggest.ts（推断） registry.ts（端口登记仓储） reconcile.ts（对账）
│   │   ├── apps/             模块：应用聚合（desktop/端口，仅一张挂靠表）
│   │   │   └── index.ts / routes.ts / model.ts / types.ts / desktop.ts / store.ts
│   │   ├── desktops/         模块：.desktop 文件观察（无表，复用 apps/desktop.ts）
│   │   │   └── index.ts / routes.ts / model.ts / types.ts
│   │   ├── unmanaged/        模块：pacman 之外的软件（白名单有界扫描 + 稀疏判断表）
│   │   │   └── index.ts / routes.ts / scan.ts（扫描/归类）/ model.ts / store.ts / types.ts
│   │   ├── unmanaged-services/ 模块：~/Service 下的未托管服务（入口探测 + 运行态；只读观察）
│   │   │   └── index.ts / routes.ts / scan.ts（扫描/入口探测）/ model.ts / store.ts / types.ts
│   │   ├── storage/          模块：磁盘/分区/挂载/目录占用（全只读，无表）
│   │   │   └── index.ts / routes.ts / model.ts（lsblk/findmnt/du 解析）/ types.ts
│   │   ├── processes/        模块：本机进程（列表/树/详情；全只读，无表）
│   │   ├── network/          模块：服务器网络事实（监听/防火墙/nginx/TLS + 放行登记 + 流量/历史/抓包）
│   │   ├── security/         模块：服务器安全事实（sshd/凭据权限/登录/更新/敏感变更）
│   │   ├── proposals/        模块：高危动作提议（动作分级 + 意见 + 设备签名决定 + 候选）
│   │   ├── filewatch/        模块：文件变更时间线（快照差分 + 历史 + 根目录管理）
│   │   ├── memory/           模块：内存检查（meminfo/PSI/Swap/Top 进程/历史曲线）
│   │   └── resources/        模块：资源热点（单元/进程聚合 + 推送 CodeBuddy 写审计文档）
│   ├── cli.ts                sysmgr-ctl：HTTP API 的薄 CLI
│   ├── mcp.ts                stdio MCP 薄壳（转发同一 HTTP API）
│   │       └── index.ts / routes.ts / model.ts（/proc 解析）/ types.ts
│   └── helper/               特权执行器（root）：actions.ts（白名单）+ agent.ts（socket 服务）
├── web/
│   ├── index.html            外壳
│   ├── app.js                导航 + 模块视图动态加载
│   ├── lib.js                前端共享工具（api/apiSend/el/loadStyle…）
│   ├── styles.css            共享设计原语
│   └── modules/              各模块视图（overview/…/services/apps/desktops/unmanaged/unmanaged-services/storage/processes/network/security/proposals/filewatch/memory/resources）
├── tests/                    node:test（core + db + packages(+graph + apt) + services + helper(端到端) + ports + projects + apps + desktops + unmanaged + unmanaged-services + storage + processes + network + security）
├── deploy/                   sysmgr.service（用户级）+ sysmgr-agent.{socket,service}.in + install-agent.sh + install-server.sh（服务器一键安装）+ nginx-sysmgr.conf（自托管 Web HTTPS 模板）
├── tools/                    运维小工具（不进运行时）：dedupe-hardlink.mjs（内容相同即硬链接，默认 dry-run）
└── docs/
    ├── architecture.md       架构、模块接口、数据流、路线图
    ├── api.md                JSON API 规范
    ├── database.md           SQLite 持久化：存什么/表原型/迁移
    ├── ports.md              端口登记：证据/结论分离、三态对账
    ├── apps.md               应用聚合：主体 × 界面面、Exec 解析、归并
    ├── desktops.md           desktop 文件观察：原样清单、状态归类、原始内容
    ├── services.md           systemd 单元：数据来源、写操作两条路径、特权助手
    ├── unmanaged.md          pacman 之外的软件：白名单扫描、归类、只落判断
    ├── unmanaged-services.md ~/Service 下的未托管服务：边界、入口探测、运行态、只读观察
    ├── storage.md            磁盘/分区/挂载/目录占用：三条命令、口径、为什么无表
    ├── processes.md          本机进程：/proc 口径、CPU% 的坑、只读不结束
    ├── storage-audit-2026-10-16.md  家目录存储勘探（一次性快照 + 提案）
    ├── python-nvidia.md      Python / CUDA 分层设计：为什么 CUDA 走 pip wheel、去重天花板在哪
    ├── security.md           权限模型、特权执行器、威胁面
    ├── server-security.md    服务器侧安全事实、提议流转与受控执行（动作分级、设备签名、助手内验签）
    └── dev-status.md         对话文档（跨会话上下文）
```

## 文档

- 架构与分层、如何新增模块：[docs/architecture.md](docs/architecture.md)
- API 规范：[docs/api.md](docs/api.md)
- 数据库设计：[docs/database.md](docs/database.md)
- 端口登记（用途探索）：[docs/ports.md](docs/ports.md)
- 应用聚合（有界面的软件）：[docs/apps.md](docs/apps.md)
- desktop 文件观察（.desktop 原样清单）：[docs/desktops.md](docs/desktops.md)
- systemd 单元与特权助手：[docs/services.md](docs/services.md)
- pacman 之外的软件（未托管）：[docs/unmanaged.md](docs/unmanaged.md)
- `~/Service` 下的未托管服务（只读观察）：[docs/unmanaged-services.md](docs/unmanaged-services.md)
- 磁盘与存储（含未挂载分区、目录占用）：[docs/storage.md](docs/storage.md)
- 本机进程（列表 / 进程树 / 详情，只读观察）：[docs/processes.md](docs/processes.md)
- 家目录存储勘探（一次性快照 + 提案）：[docs/storage-audit-2026-10-16.md](docs/storage-audit-2026-10-16.md)
- Python / CUDA 分层设计（为什么 CUDA 走 pip wheel）：[docs/python-nvidia.md](docs/python-nvidia.md)
- 安全与权限模型：[docs/security.md](docs/security.md)
- 服务器安全（事实、提议、受控执行）：[docs/server-security.md](docs/server-security.md)
- 项目状态 / 对话文档：[docs/dev-status.md](docs/dev-status.md)

## 路线图

- **Phase 1（已完成）** 只读：主机概览 + `packages` + `projects` + `ports` + `apps` +
  `desktops` + `unmanaged` + SQLite 持久化地基。
- **Phase 2（进行中）** 写操作：`services` 已接入（user 范围免 root 直接执行；
  system 范围经 root 特权助手）。其余特权动作（`packages.*`、`ports.kill`）仍只是声明。
- **Phase 3（已开始）** 更多模块：`storage`、`unmanaged-services`、`processes`
  **已完成**（均全只读）；
  `network`、`journal`、`hardware`…按痛点排序。
- **服务器安全方向**：`network`、`security` 事实模块、`proposals` 提议模块、
  动作分级与助手内设备签名验签已落地（服务器 Ubuntu 上 `packages` 走 apt 后端），
  含确定性候选（`candidates`）与低风险自动动作入口（`auto`）；接口为 HTTP API + `sysmgr-ctl` CLI，
  设计见 [docs/server-security.md](docs/server-security.md)。手机端审批 UI 与更多高风险动作执行器按需补齐。

> ⛔ **范围约束**：暂不实现安全/鉴权/保密类功能（CSRF、会话、审计等），按"无恶意攻击"假设推进。
> 但**权限分层照做**——Web 服务绝不 root、提权收敛到独立助手。

## 许可

MIT
