# services · systemd 单元

> 一个页面回答：**这台机器上跑着什么、什么坏了、开机为什么慢。**

这是本项目**第一个带写操作的模块**，也是**特权助手**的第一位使用者。

## 1. 数据来源（全部实时，零持久化）

| 端点 | 外部命令 | 说明 |
|---|---|---|
| `GET /api/services/units` | `systemctl [--user] list-units --all --output=json` + `list-unit-files --output=json` | 单元清单；两次结果按单元名 join 得到 `fileState` |
| `GET /api/services/unit/:unit` | `systemctl [--user] show <unit>` | 全部属性（`Key=Value`）+ 一组关键属性 |
| `GET /api/services/timers` | `systemctl [--user] list-timers --all --output=json` | 定时器 |
| `GET /api/services/boot` | `systemd-analyze` + `systemd-analyze blame` | 启动分阶段耗时 + 排行 |
| `GET /api/services/logs` | `journalctl -u/-‑user-unit …` | 日志尾部（可留空看该范围全部日志） |
| `POST /api/services/action` | `systemctl {,‑‑user} <verb> …` | **写操作**（见 §5） |

**没有任何表、没有迁移**：单元状态是系统事实，随时实时查；SQLite 里只会有
"这个单元是干什么的"这类推不出来的知识（尚未实现，与 `package` 备注同一挂靠模式）。

### 为什么用 `--output=json`

systemd ≥ 250 的 `list-units` / `list-unit-files` / `list-timers` 支持 `--output=json`，
省掉一整套脆弱的列对齐解析（本机 systemd **262**）。若将来遇到更老的 systemd，
`jsonCall` 会明确报"输出不是合法 JSON（需要 systemd ≥ 250）"，而不是静默给出错数据。

### 两个实测坑（已写进代码注释）

1. **`list-timers --output=json` 的 `left` 不可用**：实测 `left` 与 `next` 是**同一个绝对
   时间戳**（并非"还剩多久"），`passed` 的含义也对不上文本输出。所以模型层只取
   **绝对时间** `next`/`last`，"还剩多久 / 过了多久"一律由前端现算。
2. **`systemctl show` 对不存在的单元退出码是 0**：只给出 `LoadState=not-found`。
   因此"单元不存在"要用**属性**判断并返回 404，不能看退出码。

## 2. 概念：瞬态 / 运行期单元

`fileState` 来自 `list-unit-files`：`enabled`/`disabled`/`static`/`masked`/`generated`/
`transient`。若某个单元**不在** `list-unit-files` 里（`fileState === null`），说明它
**没有单元文件**——`systemd-run` 临时单元、会话作用域（`app-*.scope`）等，本模块称其为
**瞬态**，界面上显示为「运行期」徽标。

> 界面上只对 `service`/`socket`/`timer`/`scope` 显示该徽标：`device`/`mount` 天然没有
> 单元文件，全标上就是噪声。

## 3. 读端点

```
GET /api/services/units?scope=all|system|user     # 默认 all
→ { scope, counts, perScope:{system,user}, items:[ServiceUnit], agent:{available,socket,hint} }

GET /api/services/unit/:unit?scope=system|user    # 默认 system；非法名 400，不存在 404
→ { unit, scope, props:{[k]:string[]}, key:{[k]:string} }

GET /api/services/timers?scope=system|user        # 默认 system
→ { scope, items:[{unit,scope,activates,nextMs,lastMs}] }

GET /api/services/boot
→ { phases:[{name,ms}], totalMs, targetMs, summary, blame:[{unit,ms}], error }

GET /api/services/logs?scope=&unit=&lines=        # unit 省略＝该范围全部日志
→ { unit, scope, lines, text, error }
```

`ServiceUnit` 字段：`unit, scope, type, load, active, sub, description, fileState,
transient, failed, on`。列表**失败置顶**（`sortUnits`），前端默认只看 `service` 且只看
失败，避免 800+ 行噪声。

## 4. 写操作：范围决定权限路径

这是本模块的核心设计——**不同的 scope 走完全不同的权限路径**：

```
[ sysmgr Web 服务（用户 wing，无特权） ]
        │
        ├── systemctl --user …        ──►  用户级单元      ← 免 root，直接执行
        │
        └── unix socket /run/sysmgr/agent.sock
                    │
                    ▼
        [ sysmgr-agent（root） ]  ──►  systemctl …  ──►  系统级单元
```

sysmgr 本身就是**用户级** systemd 服务（`~/.config/systemd/user/sysmgr.service`），
操作**自己的**用户级单元不需要任何特权——于是"第一个写操作"零风险、零安装即可用。
只有**系统级**单元才需要提权，那才交给助手。

### 动词与 `--no-block`

| 动词 | 加 `--no-block` | 说明 |
|---|---|---|
| `start` `stop` `restart` `reload` | ✅ | 提交作业后**立即返回** |
| `enable` `disable` `reset-failed` | ❌ | 本身是同步操作 |

`--no-block` 的理由：一个卡住的服务会让 `systemctl restart` 阻塞到 `TimeoutStartSec`
（默认 90s），HTTP 请求跟着挂住。加了它，**参数错误仍会立即报错**（单元不存在、
名字非法都在"入队前"就失败），只有"作业何时完成"变成异步——前端 700ms 后刷新状态即可。

前端对**系统范围**的 `stop`/`disable`/`restart` 弹一次确认框。这不是安全措施，
是防手滑（`docs/dev-status.md` 决策 10：不做安全/审计）。

### argv 只有一份来源

`src/modules/services/control.ts` 的 `buildUnitCommand(scope, verb, unit)` 是**唯一**
的构造处：user 范围（本进程执行）与 system 范围（助手执行）拿到的是**同一条 argv**，
只有最前面的 `--user` 之差。于是"用户级能做什么"和"系统级能做什么"不会漂移。

### 为什么不是 `sudo` / polkit —— 为什么非得装个助手

**根本约束**：`systemctl --user` 与 `systemctl`（系统）是两个**互相独立**的 systemd
实例。用户实例只能管你自己的会话单元；系统实例在内核/systemd 层面**只接受 root 或
经 polkit 显式授权的人**。不存在"用用户身份操作系统单元"的中间地带。

所以真正的问题不是"要不要提权"，而是"**把提权收窄到什么程度**"。三条路：

| 方案 | 后果 |
|---|---|
| 让 `sysmgr.service` 跑成 **root** | 一个监听 HTTP 的进程持有完整 root，任一 bug 即整机沦陷。与"Web 服务绝不 root"直接冲突 |
| 给该用户授权 **`sudo systemctl`** 或 polkit `manage-units` | **这等于给 root**：`manage-units` 包含 `StartTransientUnit`，于是 `systemd-run --unit=x /bin/sh -c …` 能以 root 跑**任意命令**。而且 polkit 默认动作是 `auth_admin`——需要**交互式认证代理**弹窗输密码，浏览器页面没有这个弹窗；为绕开它就得写一条"跳过认证"的规则，那是**永久、全局、对所有该用户进程生效**的 root 授权 |
| **窄助手**（本项目的做法） | 只认 7 个动词 + 校验过的单元名；**没有任何任意执行路径** |

关键差别**不在于"谁能连"**（socket 是 `0600` + 属主是你，与 polkit 按用户授权其实是同一粒度），
而在于**能干的事有多宽**：若 HTTP 层出 bug，窄助手下最坏也只是对形如 `foo.service` 的
合法名字做启停/启禁用；`manage-units` 则是"随便跑什么都可以"。

**为什么"必须装一次"**：授予特权这件事本身需要一个**已经有特权的人**去做。没有任何设计
能让用户级服务凭自己拿到 root——要么安装时 `sudo` 一次，要么接受上面那条更宽的授权。
助手把这个不可回避的动作压成了两条命令（安装 / 卸载各 3 行），而且**可选**：
读功能与用户级单元启停完全不依赖它。

**装完也不常驻**：socket 激活 + 空闲退出，平时 `/run/sysmgr/agent.sock` 只是个文件、
**没有进程**（见下节）。"多一个 root 进程"的心理成本实际接近于零。

换个角度看：**这里的提权不是为了保密，是为了把失败半径钉死。** Web 服务的故障半径
被限制在"若干白名单动词"，而不是"整台机器"。

## 5. 特权助手（sysmgr-agent）

**整个项目里唯一以特权运行的组件。**组成：

| 文件 | 职责 |
|---|---|
| `src/helper/actions.ts` | **动作白名单**：`{action, args}` → argv；协议解析 |
| `src/helper/agent.ts` | unix socket 服务：串行化、执行、回结构化结果 |
| `src/core/privileged.ts` | 客户端（Web 服务侧）：一次连接 = 一个请求 |
| `deploy/sysmgr-agent.{socket,service}.in` | systemd 单元模板 |
| `deploy/install-agent.sh` | 安装（`sudo bash …`） |

### 安装 / 卸载

```bash
sudo bash ~/Projects/sysmgr/deploy/install-agent.sh    # 生成单元 + enable --now socket
# 卸载：
sudo systemctl disable --now sysmgr-agent.socket
sudo rm -f /etc/systemd/system/sysmgr-agent.{socket,service}
sudo systemctl daemon-reload
journalctl -u sysmgr-agent -f                          # 看助手日志
```

未安装时，system 范围的写操作返回 **503** 并附上安装命令；前端把那些按钮置灰，
鼠标悬停显示同样的提示。**只读功能不受影响。**

### socket 激活 + 空闲退出

- `.socket` 单元持有 `/run/sysmgr/agent.sock`，**平时没有常驻进程**；
  第一次连接时 systemd 才拉起 `.service`（监听 fd 以 fd 3 传入）。
- 助手空闲 **5 分钟**自行退出（`SYSMGR_AGENT_IDLE_MS`），下次连接再被拉起。
  于是一个能提权的进程几乎从不驻留内存。
- 独立运行（开发/测试）：`SYSMGR_AGENT_SOCKET=/tmp/xxx.sock node src/helper/agent.ts`
  ——`tests/helper-agent.test.ts` 就是这么端到端验证它的。

### 信任边界（助手的全部防线）

1. 请求只允许 `{action, args}` 这种**结构化**形状，**绝不接受命令字符串**；
2. `action` 必须在 `HELPER_ACTIONS` 白名单内，否则拒绝；
3. 参数在助手侧**再校验一次**（`isValidUnitName`），调用方不可信；
4. 永远以 **argv 数组** + `shell:false` 执行，不经 shell；
5. 全局**串行化**队列（与 pacman 的 `db.lck`、systemd 作业排队同理）；
6. 请求体 ≤ 64 KiB，超出即拒；stdout/stderr 截断到 32 KiB；
7. 访问控制由 **socket 属主/权限**承担：`SocketMode=0600` + `SocketUser=<你>`，
   因此只有你能连上。systemd 的设计文档建议的 `SO_PEERCRED` 校验，
   **Node 没有暴露该 API**，故以 socket 属主作为等价手段（在"无恶意攻击"的前提下足够）。

助手**不碰数据库**、不含业务逻辑，只做"白名单 → argv → 执行 → 回结果"。
每次执行往 stdout 打一行（`action=… argv=… code=… ms`），由 journald 收走——
这是排查用的操作日志，不是审计功能。

### 与模块声明的一致性

助手实现的 action id 必须与模块 `Module.actions` 里声明的**一一对应**。
`tests/services.test.ts` 用"棘轮"断言守着这件事：助手不许实现未声明的动作；
services 已声明的必须全部实现；其他模块"声明了还没实现"的动作只允许出现在
一份显式待办清单里——新增一个就会测试失败（要么补实现，要么显式登记）。

## 6. 边界与取舍

- **转义设备名不可操作**：systemd 把设备名里的 `-` 转义成 `\x2d`
  （`dev-disk-by\x2ddesignator-esp.device`），反斜杠不在 `isSafeArg` 白名单内。
  这类是内核生成的 `device` 单元，本就不能启停，属可接受取舍。
- **`mask`/`unmask` 故意不在白名单**：mask 掉一个核心单元足以把系统搞坏，
  而收益极小。
- **不做审计/鉴权/CSRF**（决策 10）：按"无恶意攻击"假设推进。
- **不镜像系统状态**：不建 `unit` 表，不缓存单元列表。
- **不做 web 终端**：助手只跑白名单动词，不是任意 shell。

## 7. 实测（本机快照，2026-10-16 重测）

```
单元 875 个（系统 501 / 用户 374）；失败 2 个（都是我调试时留下的 systemd-run 临时单元，
  跑的是 /usr/bin/ss -tulpnH）；瞬态（＝没有单元文件的运行期单元）597 个；定时器 4 个
系统单元文件 544 个 / 用户单元文件 191 个（`list-unit-files`，与上面的"单元"不是一个口径：
  前者含系统预置的未被激活单元，后者只数已加载的）
启动：firmware 19.9s + loader 8.2s + kernel 0.47s + initrd 2.6s + userspace 10.1s = 41.4s
blame 头部：man-db.service 20.5s · NetworkManager-wait-online.service 6.0s · TPM 设备单元 3.4s
```

> 单元总数会随 `systemd-run`/`.scope` 的来去实时变动，**别把上面的数字当固定值**；
> 要看当下就 `GET /api/services/units` 或看「服务与单元」页。

顺带一提：首页「概览」的失败单元计数就是本模块 `summary()` 贡献的。
