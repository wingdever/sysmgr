# 服务器安全：事实、提议与受控执行

sysmgr 在服务器上以同一 core 与模块体系运行，为服务器上的 `codebuddy` worker、`agent-host` 与手机提供结构化安全事实、提议流转和受控执行。HTTP 层保持无鉴权、仅回环；高危动作的授权不放在 HTTP 层，而在 root 特权助手内以设备身份签名验签完成。

## 1. 部署形态

- 服务器为 Ubuntu 24.04（云主机，4G 内存），运行用户 `agent`；sysmgr 以用户级 systemd 服务运行，只监听 `127.0.0.1`，与 `codebuddy-service`、`agent-host` 同用户。安装/重装用 `sudo SUDO_USER=agent bash deploy/install-server.sh`（安装用户服务 + 启用批准校验的 root 助手并自检）。
- 特权助手以 system 级 socket 激活服务运行（root，空闲退出），动作白名单、风险分级与参数约束静态定义在助手侧（`src/modules/proposals/catalog.ts`）。
- 助手单元的环境变量：
  - `SYSMGR_OWNER_HOME`：被管理用户（`agent`）的家目录，凭据白名单与设备公钥表相对它定位；
  - `SYSMGR_AUTHORIZED_KEYS`：设备授权公钥表，默认 `$SYSMGR_OWNER_HOME/Projects/agent/user/remote/authorized_keys`；
  - `SYSMGR_APPROVAL_ENFORCE=1`：对 `approval` 级动作强制验签并记录单次使用（服务器部署启用；安装时 `SUDO_USER=agent SYSMGR_APPROVAL_ENFORCE=1 bash deploy/install-agent.sh`）；
  - `SYSMGR_APPROVAL_LEDGER`：已使用批准的单次记录，默认 `/var/lib/sysmgr/approvals-used.log`（root 所有）。
- Linux 通用模块（`services`、`ports`、`processes`、`storage` 等）直接可用；`packages` 在 Ubuntu 上走 apt 后端（本机 Arch 走 pacman）。

## 2. 事实面

### network

- 监听与暴露面：监听套接字、进程归属、回环与公网监听的区分，并与 `listener` 放行登记对账。
- nginx 站点、反代目标与 TLS 证书到期时间。
- nft / ufw 的规则与状态摘要。
- 实时流量（`/api/network/traffic`）：各接口 `rx_bytes` / `tx_bytes` 累计与速率（两次采样差分，`/sys/class/net` 读取免 root）；按连接展示 TCP 收发字节（经助手 `network.ssTraffic` 的 root `ss -tuanpiH` 取得，未装助手时仅本用户套接字）。
- 流量历史（`/api/network/traffic/history`，CLI `traffic-history`）：进程每 `SYSMGR_TRAFFIC_SAMPLE_SEC`（默认 15 秒）把各接口累计与速率写入 `traffic_sample`，按 `SYSMGR_TRAFFIC_RETENTION_HOURS`（默认 168 小时）滚动清理；按接口与时间窗口分桶聚合，返回统计量与疑似尖峰（超过 mean + 2σ 且 > 4×均值且 > 1 kbps）。
- 按规则抓包（`/api/network/captures*`，CLI `capture` / `captures`）：**抓包策略**（`captureDir/policy.json`，缺省为内置默认：接口 `eth0`、端口 `22,53,80,443,8443,8444`、不限主机、最长 120 秒、最多 50000 包、完整包）是硬护栏。
  - `network.startCapture`（**`auto`**）：在策略范围内按结构化规则（`iface`、`proto` tcp/udp/icmp/any、可选 `host`、`port`、`durationSec`、`maxPackets`）抓包，助手校验策略后在后台启动带 `timeout` 的 `tcpdump`，写入 `/var/lib/sysmgr/captures/<id>.pcap` 与 `<id>.json`；超出策略会被拒并提示走改策略。策略非空端口/主机列表时，请求必须指定并命中其一。
  - `network.stopCapture`（`auto`）：停止抓包。
  - `network.setCapturePolicy`（**`approval`**，需设备签名批准）：修改可抓的接口/端口/主机/时长/包数/截断长度（CLI `capture-policy propose`；当前策略见 `GET /api/network/capture-policy`、CLI `capture-policy show`）——扩大抓包范围属于高权限操作。
  - 支持列出、下载 pcap、删除（运行中拒绝删除）。抓包文件是唯一真源，不入库。

### security

- sshd 生效配置（`sshd -T`：PermitRootLogin、PasswordAuthentication、Port、AllowUsers 等）。
- 凭据文件元数据：`agent/user/`、`codebuddy-service/data/`、CodeBuddy CLI 登录态、nginx 密钥、`~/.ssh`、systemd user unit 的路径、权限与是否含明文环境变量；只报元数据，不读值、不落值。
- 登录失败与最近登录摘要；失败的 systemd unit。
- 安全更新计数（apt）；进程与磁盘资源（复用 `processes`、`storage`）。
- 敏感文件名与近 7 天变更（只给元数据）。

### resources（资源热点与审计文档）

- `GET /api/resources/heavy`（CLI `heavy`）：读 `/proc` 计算每进程瞬时 CPU（两次 ticks 差分，必要时做 ~500ms 短窗口采样），按 systemd 单元（`/proc/<pid>/cgroup`，区分 user/system）或进程名聚合 CPU、RSS、进程数、运行时长、监听端口与代表命令；超过阈值（默认内存 ≥ `SYSMGR_HEAVY_MEM_MB`=100MB 或 CPU ≥ `SYSMGR_HEAVY_CPU_PCT`=5%）标记为热点，并对热点/Top 10 的单元补 `systemctl show` 元数据（描述、active、enabled、fragment 路径）。
- `POST /api/resources/audits`（CLI `audit`）：把热点快照派工给 CodeBuddy（默认 `codebuddy-manager`，`SYSMGR_AUDIT_WORKSPACE_ID/INSTANCE` 可改），要求它只读调查每个应用、把 Markdown 分析文档写到 `SYSMGR_AUDIT_DIR`（默认 `~/.local/share/sysmgr/audits/`）并给出处理建议（保留/可关闭/降级/观察）；不得自行停止服务，可把 `services.stop/disable` 等建议提交为待审批提议。记录在 `resource_audit` 表；`GET /api/resources/audits`、`/audits/:id`（含文档正文）；Web 有「资源热点」页（热点表、一键推送、查看文档）。

### memory（内存检查）

- 实时事实 `GET /api/memory/facts`：`/proc/meminfo` 细分（总量/可用/空闲/Buffers/Cached/SReclaimable/Shmem/Slab/PageTables/KernelStack/Dirty/Writeback/Commit/Swap/HugePages）、`/proc/pressure/memory` 的 PSI（some/full 的 avg10/60/300）、按 RSS 排序的 Top 进程（复用 processes 解析）；压力等级 `ok / warn（≥85% 或 PSI some avg10≥10）/ high（≥95% 或 ≥30）`。
- 历史 `GET /api/memory/history?hours=24&maxPoints=240`：每 `SYSMGR_MEMORY_SAMPLE_SEC`（默认 15 秒）写入 `memory_sample`（保留 7 天），分桶聚合返回平均/峰值使用率、最低可用、最高 Swap 使用率与压力时段（≥90% 或 PSI some avg10≥10）。
- CLI `memory [--top n]` / `memory-history`；Web 有「内存」页（压力提示、使用率条、meminfo 明细、历史曲线、Top 进程）。

### filewatch（文件系统变更时间线）

- 独立的 `filewatch` 模块：按 `SYSMGR_FILEWATCH_SCAN_SEC`（默认 60 秒）对监控根目录（默认 `~/.ssh`、`~/.config/systemd/user`、`~/Projects/agent/user`、`/etc/ssh`、`/etc/nginx`、`/etc/systemd/system`，可增删）做元数据快照（类型/大小/mtime/权限/属主；≤256KB 的文件附内容 SHA-256，不读大文件、不存内容），与上次快照差分出 `added / removed / modified` 事件并写 `fs_change`（默认保留 30 天）。
- 首次扫描某根目录只做基线不产生变更；目录自身 size/mtime 变化不计入事件。`GET /api/filewatch/changes?hours=24`、`/roots`、`/status`，`POST /api/filewatch/scan` 立即扫描；CLI `filewatch roots|add-root|remove-root|scan|changes|status`；Web 侧有「文件变更」页。
- 只能读到当前用户有权限的路径（/etc 下 root-only 项会记为不可读跳过）；根目录在 `watch_root` 表（用户知识）。

### 放行登记（用户知识）

- `exposure_allow` 表，`kind` 取 `listener`（公网监听，target 形如 `tcp/8443`）、`login`（允许的登录方式）、`admin_source`（信任的管理来源）。
- 与端口登记同属「用户自己的知识」：实时系统状态不镜像入库，放行登记落在 SQLite。

### 事实与判断的分界

- sysmgr 只给客观事实与确定性候选（公网监听不在放行登记、凭据文件权限过宽、sshd 危险配置、安全更新积压、失败 unit 等），候选不是最终提议。
- 「是否可疑、优先级、该不该关、改成什么」由 agent 判断，分析文字归 agent。
- 提议里的事实证据必须引用 sysmgr 采集的 fact；agent 文字不能替代事实。

## 3. 动作分级

分级与参数约束静态定义在动作清单（`src/modules/proposals/catalog.ts`），助手与提议模块共用同一份定义；不信任调用方，也不由 agent 自行申报。

### 自动执行（`tier = auto`，低风险、收窄）

| 动作 id | 参数 | 说明 |
|---|---|---|
| `services.restart` | `unit` | 重启服务单元 |
| `services.reset-failed` | `unit` | 重置失败单元的失败状态 |
| `security.tightenPermissions` | `path` | 对凭据白名单路径执行 `chmod go-rwx`（只收紧） |
| `network.blockIp` | `ip` | 单个源 IP 插入 iptables/ip6tables `INPUT` DROP（拒绝回环地址） |
| `network.unblockIp` | `ip` | 移除对应 DROP 规则 |
| `apt.update` | 无 | 刷新软件包索引（`apt-get update`；`apt.upgrade` 的前置自动动作） |

### 必须提议（`tier = approval`，高风险）

| 动作 id | 参数 | 执行者 | 说明 |
|---|---|---|---|
| `services.start` | `unit` | helper | 启动 systemd 单元 |
| `services.stop` | `unit` | helper | 停止 systemd 单元 |
| `services.enable` | `unit` | helper | 启用开机自启 |
| `services.disable` | `unit` | helper | 禁用开机自启 |
| `services.reload` | `unit` | helper | 重载单元配置 |

- `services.*` 还接受可选参数 `scope`：缺省/`system` 操作系统级单元（root 助手执行 `systemctl`）；`root-user` 操作 **root 的用户级 systemd 实例**（助手以 `systemctl --user` + `XDG_RUNTIME_DIR=/run/user/0` 执行，例如 root 名下的 `openclaw-gateway.service`）。`scope=root-user` 仅允许 approval 级动词（start/stop/enable/disable/reload），自动级动作（restart/reset-failed）会被拒绝。
| `apt.upgrade` | 无 | codebuddy | 升级待更新软件包（复杂操作：批准后移交 CodeBuddy agent，由它调用助手执行 `apt-get -y upgrade` 并做校验/收尾） |

**执行者**：每个动作在清单里声明 `executor`——`helper` 表示批准后由 sysmgr 的 root 特权助手直接执行这个原子动作；`codebuddy` 表示批准后把提议移交给 CodeBuddy agent 执行（经 `codebuddy-service` 的 `POST /assignments` 派工，默认目标实例 `workspace_id 4 / instance 1`，可用 `SYSMGR_CODEBUDDY_URL`、`SYSMGR_CODEBUDDY_TOKEN_FILE`、`SYSMGR_EXECUTOR_WORKSPACE_ID`、`SYSMGR_EXECUTOR_INSTANCE` 覆盖）。

其余高风险方向（改 sshd 配置、改防火墙策略、改监听地址或 nginx/TLS 配置、增删设备授权或凭据、批量封禁 CIDR）按同一机制进入清单：先登记动作与执行器，才可经提议与签名批准执行。

### 确定性候选与自动动作入口

- `GET /api/proposals/candidates`（CLI `candidates`）：由事实直接算出的候选——未放行公网监听（按 protocol/port 去重）、凭据路径权限过宽、sshd 弱配置（root 直登、密码登录、空密码）、安全更新积压、失败的 systemd 单元。每条带规则、严重度、fact 快照与可建议动作（`auto` 或 `approval`）；候选不是正式提议，由消费方判断后再提交。
- `POST /api/proposals/auto`（CLI `auto --action a --args '{}'`）：低风险自动动作的执行入口，只接受 `tier = auto` 的动作；`approval` 级动作会被拒并提示走提议。执行经特权助手。

## 4. 提议

提议是 sysmgr 的领域对象，真值落在 SQLite（`proposal`、`proposal_comment`）。

- **字段**：动作 id、参数（规范化 JSON）、参数哈希、引用的 fact、分析建议、回滚方式、来源、创建 / 过期时间、状态、决定信息、执行结果。
- **原子性**：一条提议只建议一个原子动作（一个动作 id + 参数）。`facts` 只允许引用与本动作直接相关的事实 kind（如 `apt.upgrade` 仅 `security.updates`、`services.*` 仅 `network.listener` / `security.failedUnit`、`security.tightenPermissions` 仅 `security.credential`）；`analysis` ≤2000 字符，只写本动作的依据与影响，多个问题不混进同一条提议——各自另提或写进审查报告。
- **状态**：`pending → approved → executed / failed`；`pending → rejected`；另有 `expired`、`superseded`、`rolled_back`。
- **只增不改**：提议正文不可变。要改参数或换动作就提交新提议，并标 `supersedes` 旧提议，旧提议变 `superseded`。需要并列选择时提交相互替代的多个提议，各自带代价与回滚，用户选一个签。
- **意见**：任何能读到提议的 agent 可追加意见——支持、反对、补充证据、风险点、执行注意——带作者与时间；只是附件，不改变提议。
- **过期**：默认有效期 7 天（60 秒～30 天可调）；到期待议提议变 `expired`，不自动执行任何事。

## 5. 决定与执行

- **决定 = 设备身份签名**：按 agent-specs `docs/v2/identity/approval.md` —— 手机用与远程控制同一把设备密钥对「提议 id + 动作 id + 参数规范化哈希 + 选择 + 过期时间」签名。
- **可信公钥**：取自 `agent` 的 `user/remote/authorized_keys`（既有已授权设备公钥表），不另建设备登记。
- **验签在执行点**：助手校验动作分级与参数白名单；`approval` 级动作在 `SYSMGR_APPROVAL_ENFORCE=1` 时要求请求携带批准载荷，助手独立验签、核对动作与参数哈希、检查过期，并以提议 id 记录单次使用（`SYSMGR_APPROVAL_LEDGER`，防重放）。sysmgr 路由、codebuddy 或任何同用户进程即便直连助手 socket，也拿不到有效签名，闸门不被绕过。
- **决定可经任意渠道搬运**：签名绑定所批内容，`agent-host`、`codebuddy` 转交或手工粘贴均可；通道只负责运输，不负责认证。
- **读与评论**：同设备渠道（本机回环、`agent-host` 代理手机）均可读取提议与追加意见，不要求签名。
- **缓冲期与撤销**：`codebuddy` 执行的提议在批准后先进入缓冲期（`SYSMGR_APPROVAL_GRACE_SEC`，默认 60 秒；`dispatchAt` 记录到点时间），期间尚未移交（`executorRef` 为空），用户可用设备签名再签一个 `reject` 调 `POST /api/proposals/:id/revoke`（CLI `proposals revoke`）撤销批准，提议变 `rejected` 且不再派工；缓冲期结束由进程内调度（每 3 秒扫描 `dispatchAt` 到期项）派工，进程重启后也会续上。`helper` 执行的动作批准后立即执行，无缓冲期。
- **进度、打断与恢复**：执行中的 `codebuddy` 提议可通过 `GET /api/proposals/:id/progress`（CLI `proposals progress`）向 `codebuddy-service` 取该 assignment 的进度快照（文本尾段、最近工具调用、ACP 会话 id）并回存；若执行者已产出最终报告而动作结果未写回，会按报告状态自动收尾。`POST /api/proposals/:id/interrupt`（CLI `proposals interrupt`）取消该 assignment 并记录暂停点与会话 id（状态仍 `approved`、`pausedAt` 非空）；`POST /api/proposals/:id/resume`（CLI `proposals resume`）以保存的 `resumeSessionId` 派发新的 assignment 继续（`resumeCount` 递增）。
- **异步执行**：执行者调用 `proposals run <id>` 时立即返回 `accepted`，已批准动作在后台由特权助手执行并回写结果（避免执行者命令超时打断长操作，如软件升级）；执行者随后用 `proposals progress <id>` 查看 `executed` / `failed`。同一提议执行中重复 `run` 返回 409 `proposal_run_in_flight`。
- **执行**：提议模块校验签名后按 `executor` 移交：
  - `helper`：sysmgr 调用助手，助手再次验签后执行，结果写回提议（`executed` / `failed`）。
  - `codebuddy`：sysmgr 保存批准对象，经 `codebuddy-service` 派发一个 Assignment（提示词包含提议 id、动作、参数、依据、回滚与执行边界：只执行本条已批准动作，收尾只能用 `auto` 级动作，判断不该执行时用 `finish --fail` 结束）；派工成功后提议保持 `approved` 并记录 `executorRef`（assignmentId），派工失败记 `failed`。执行者调用 `proposals run <id>`（sysmgr 用保存的批准对象调助手执行动作）把结果写回 `executed` / `failed`；也可调用 `proposals finish <id> --ok|--fail --summary` 直接回写结论。

## 6. 分工与消费

- **sysmgr**：事实采集、确定性候选、提议存储与流转、受控执行。
- **codebuddy**：`server-audit` 读事实、做归因与优先级、写分析与建议，经 CLI / HTTP 提交提议与意见；审查报告留在 `codebuddy-service` 报告历史，提议进 sysmgr。
- **agent-host 与手机**：经同设备渠道拉取提议、追加意见、转交签名决定。
- **接口**：HTTP API（`/api/network/*`、`/api/security/*`、`/api/proposals/*`，含执行者用的 `POST /api/proposals/:id/run`、`/finish`、`/progress`、`/interrupt`、`/resume`、`/revoke`；以及 `/api/filewatch/*`、`/api/memory/*`、`/api/resources/*`）加薄 CLI `sysmgr-ctl`（`facts security|network`、`candidates`、`auto`、`allow`、`traffic-history`、`capture`、`captures`、`memory`、`memory-history`、`heavy`、`audit`、`audits`、`audit-doc`、`filewatch`、`proposals actions|list|get|submit|comment|decide|run|finish|progress|interrupt|resume|revoke`）；另有零依赖 stdio MCP 薄壳 `src/mcp.ts`（工具 `sysmgr_facts`、`sysmgr_candidates`、`sysmgr_actions`、`sysmgr_proposals_list|get|submit|comment|decide`、`sysmgr_auto`），只做协议适配与转发，所有能力仍走同一 HTTP 路由。

## 7. 自托管 Web 页面

- sysmgr 自带 Web 控制台（`web/`，静态页面 + `/api/*`），默认只在回环 `127.0.0.1:5180` 无鉴权使用。
- **可选令牌鉴权**：设置 `SYSMGR_AUTH_ENABLED=1`（或提供 `SYSMGR_AUTH_TOKEN` / 令牌文件）后，除 `/api/health`、`/api/auth`、`/api/login`、`/api/logout` 与静态资源外的所有 `/api/*` 都要求认证：
  - 浏览器：`POST /api/login {token}` 换 HttpOnly、SameSite=Strict 的 HMAC 会话 cookie（7 天，HTTPS 下带 Secure）；`POST /api/logout` 退出；未登录时 Web 页面显示令牌登录门。
  - CLI / 服务调用：`Authorization: Bearer <token>`；`sysmgr-ctl`、MCP 薄壳和 `codebuddy-service` 的 `/api/sysmgr/*` 代理会自动读取同一令牌文件。
  - 令牌来源：`SYSMGR_AUTH_TOKEN` 环境变量，或令牌文件（默认 `~/.local/share/sysmgr/web-token`，启用且不存在时由 sysmgr 自动生成 0600）。
  - cookie 认证的写请求额外校验 `Origin` 与 `Host` 同源；Host 白名单可用 `SYSMGR_PUBLIC_HOSTS=ip:port,ip` 追加对外访问的主机名。
- **对外部署**：用 `deploy/nginx-sysmgr.conf`（nginx TLS 8445 → `127.0.0.1:5180`，透传 `Host` 与 `X-Forwarded-Proto`）；sysmgr 用户服务加环境变量 `SYSMGR_AUTH_ENABLED=1`、`SYSMGR_PUBLIC_HOSTS=<公网IP>:8445,<公网IP>`。本机回环默认不启用鉴权。

## 8. 待定

- 其余高风险动作（sshd 配置、防火墙策略、nginx/TLS 配置、设备授权撤销）的执行器。
- 提议的细分编辑与多方案 UI 呈现留待实际使用中调整。
- 手机端提议列表/进度需手动刷新（尚无推送/自动轮询）。
