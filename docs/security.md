# 安全与权限模型

> ⚠️ **状态：部分暂缓。** 项目已明确决定**不实现安全/鉴权/保密类功能**
> （CSRF、会话、鉴权、审计），按"无恶意攻击"假设推进（见 `dev-status.md` 决策 10）。
> 但**权限分层**（Web 服务绝不 root、提权收敛到独立助手）**已按本文件 §3 落地**，
> 它解决的是一致性与故障半径问题，不只是安全。
> 其中"仅回环 / Host 白名单 / argv 无 shell / `isSafeArg()`"等**零成本**措施已内置并保留。

## 1. 威胁模型

一个"能在浏览器里管理系统（装软件、启停服务、挂载磁盘）"的服务，是高价值目标。主要威胁：

| 威胁 | 后果 | 对策 |
|---|---|---|
| 命令注入（包名/单元名/路径） | 任意命令执行 | argv 数组 + 无 shell + `isSafeArg()` 白名单 |
| 提权滥用（Web 服务 = root） | 攻破 Web 即 root | Web 服务**绝不** root；特权收敛到 helper |
| CSRF | 本机恶意页面触发写操作 | 会话令牌 + 同源校验 + POST 专用 |
| DNS rebinding | 远程页面访问本机服务 | 校验 `Host` 头白名单；仅绑回环 |
| 并发冲突 | 数据库/服务状态损坏 | 全局互斥 + 与目标子系统协调 |
| 本地其他用户访问 | 越权操作 | socket 权限限定、回环监听 |

## 2. 权限分层

### 只读（免 root）
构成 Phase 1 全部能力，例如：

- packages：`pacman -Q`/`-Qi`/`-Qdtq`/`-Qmq`/`-Qu`/`-Ss`/`-Si`、`du -sb`
- core：`statfs`（Node `fs.statfsSync`）、`os.*`

### 写操作（需 root）—— 交给独立执行器
`pacman -S/-Rns/-Syu`、`paccache`、**系统级** `systemctl`、`mount` 等需要特权。
**绝不让 `src/index.ts` 以 root 运行。**

### 例外：用户级 systemd 操作（免 root，直接执行）
`systemctl --user …` 操作的是**本用户自己的**单元，不需要任何特权。
sysmgr 本身就是用户级服务，因此 services 模块的 user 范围**不经助手**——
这是"第一个写操作"能做到零风险、零安装的原因（见 `docs/services.md` §4）。

## 3. 通用特权执行器（**已实现**：services 的 system 范围动词）

完整使用说明见 **[services.md](services.md)**；此处只记架构与安全要点。

```
[ Web 服务 (用户 wing) ] --unix socket--> [ sysmgr-agent (root) ] --> 目标程序
        src/index.ts                        src/helper/                 argv[]
     /run/sysmgr/agent.sock  ← deploy/sysmgr-agent.socket（socket 激活，平时无常驻进程）
```

- **形态**：systemd **system** socket + service（root）。socket 激活：只在有连接时
  拉起服务（监听 fd 经 fd 3 传入），空闲 5 分钟自行退出。
- **动作来源**：只接受 `HELPER_ACTIONS` 中登记的动作 id，且这些 id 必须同时出现在
  某个模块的 `Module.actions` 里（`tests/services.test.ts` 用棘轮断言守着一致性）。
  **不接受任意命令。**
- **协议**：一行结构化 JSON（换行分隔）：
  ```json
  { "action": "services.restart", "args": { "unit": "NetworkManager.service" } }
  ← { "ok": true, "code": 0, "stdout": "", "stderr": "" }
  ```
- **校验**：参数在**助手侧再校验一次**（`core/exec.ts` 的 `isSafeArg` / `isValidUnitName`）。
  调用方（Web 服务）不可信。
- **执行**：一律 `execFile(bin, argv, { shell: false })`，argv 由
  `modules/services/control.ts` 单点构造（与 user 范围同源）。
- **socket 权限**：`SocketMode=0600` + `SocketUser=<你>`（由 systemd 保证），
  即 `srwx------` 且属主是 Web 服务用户 → **只有该用户能连**。
  systemd 文档建议的 `SO_PEERCRED` 校验，**Node 未暴露该 API**，故以 socket 属主
  作为等价手段（在"无恶意攻击"假设下足够，见决策 10）。
- **互斥**：全局串行化队列（未来 packages 动作需协调 `/var/lib/pacman/db.lck`）。
- **日志**：每次执行往 stdout 打一行（`action=… argv=… code=… ms`），journald 收走。
  **不写独立审计文件**——按决策 10 不做审计功能，这只是排查用的操作日志。

## 4. Web 层安全（已实现 / 明确不做）

| 措施 | 状态 | 位置 |
|---|---|---|
| 仅监听 `127.0.0.1` | ✅ | `core/config.ts` |
| `Host` 头白名单（防 DNS rebinding） | ✅ | `core/server.ts` |
| JSON `no-store` 缓存头 | ✅ | `core/server.ts` |
| 静态资源路径穿越防护 | ✅ | `core/static.ts` |
| argv 数组、无 shell | ✅ | `core/exec.ts` |
| 外部输入白名单校验（`isSafeArg` / `isValidUnitName`） | ✅ | `core/exec.ts` |
| 提权收敛到独立助手（Web 服务绝不 root） | ✅ | `src/helper/` |
| 写操作前端二次确认（防手滑） | ✅ | `web/modules/services.js` |
| 会话令牌 / CSRF / 鉴权 / 审计 | ❌ **明确不做** | 决策 10 |

> 服务器侧高危动作的授权不走 HTTP 层，而在 root 特权助手内以设备身份签名验签完成；
> 见 [server-security.md](server-security.md)。


## 5. 明确禁止的做法

- ❌ `child_process.exec("pacman -S " + name)` —— 字符串拼接 + shell。
- ❌ 让 `src/index.ts` 以 root 运行。
- ❌ 监听 `0.0.0.0` 却无鉴权。
- ❌ 特权执行器接受"任意命令/任意参数"（必须只认已声明的动作 id）。
- ❌ 以 `-` 开头的外部输入直接透传（会被当作程序选项）。
- ❌ 模块路由绕过命名空间而互相覆盖。

## 6. 部署建议

- Web 服务：systemd **用户**服务（`deploy/sysmgr.service`），随用户登录启动。
  本机已 `enable --now` 并开启 `loginctl enable-linger`，登出后仍常驻。
- 特权执行器：systemd **系统** socket+service（`deploy/sysmgr-agent.*.in`），
  独立权限，socket 激活（平时无常驻进程），空闲自动退出。
- 二者通过 unix socket 通信，**不经过网络**。
- ⚠️ 助手的 systemd 单元**不加挂载命名空间类加固**（见 §6.2）：
  它以 root 运行 `systemctl`，需要与系统一致的文件系统视图。

### 6.1 已启用的 systemd 加固

```ini
NoNewPrivileges=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
SystemCallFilter=@system-service
UMask=0077
```

### 6.2 ⚠️ 端口归属 vs 挂载命名空间（踩坑记录）

**不要**给 `sysmgr.service` 添加任何基于**挂载命名空间**的加固：

```
PrivateTmp / PrivateMounts / ProtectSystem / ProtectHome / ReadWritePaths
ProtectKernelTunables / ProtectKernelModules / ProtectControlGroups
```

原因（已实测）：这些指令会为服务建立私有挂载命名空间，此后该进程**无法读取
命名空间之外进程的 `/proc/<pid>/fd`**（`readlink` 返回 `Permission denied`）。
而 `ss -p` 正是通过遍历 `/proc/*/fd` 把套接字 inode 映射回进程的，于是：

- `ss -tulpnH` 仍会列出端口，但**丢失 `users:(...)` 字段**；
- `ports` 模块因此拿不到 PID/cwd/cmdline，**"这个端口属于哪个项目"直接失效**。

验证方法（起一个监听进程，看 API 是否报出它的 cwd）：

```bash
python3 -m http.server 5199 --bind 127.0.0.1 &
curl -s http://127.0.0.1:5180/api/ports/listening | grep -A3 '"port": 5199'
# process 数组非空即正常；为空说明被挂载命名空间挡住了
```

同理，**不要启用 `MemoryDenyWriteExecute`**（Node/V8 的 JIT 需要可写可执行内存），
也**不要设置 `CapabilityBoundingSet=`**（实测会让 `ss` 完全无法枚举套接字；
且用户服务本就不持有 capability，无收益）。

> 结论：本项目的"进程归属"能力与挂载命名空间加固**二选一**。我们选择能力，
> 用非挂载类加固（上表）作为补偿。
