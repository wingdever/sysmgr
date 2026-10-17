# unmanaged-services · 未托管服务

> 一个页面回答：**`~/Service` 下有哪些 systemd 不管的常驻服务、怎么启动、在不在跑、
> 听什么端口、配置在哪、我记过没有。**

第一原则照旧：**发现实时、只落判断**。清单每次现扫（`~/Service` 下一层），
启动入口 / 运行态 / 监听端口 / 配置 / 依赖清单全部现场推导；
数据库里只有一张**稀疏挂靠表**，存推不出来的三样东西（备注 / 启动方式 / 归属项目）。

## 1. 边界：`~/Service` 是"给别的程序用"的那一格

软件在这台机器上分三个格子（判据 = **真源在谁手里 / 消费者是谁**）：

| 格子 | 谁在用它 | 真源 | 归哪个模块 |
|---|---|---|---|
| **pacman 包**（含 AUR） | — | 上游仓库 | `packages` |
| **未托管软件**（`~/Software`） | **人**（双击、敲命令） | 第三方成品 | `unmanaged` |
| **未托管服务**（`~/Service`） | **别的程序**（连端口、调接口） | 第三方成品 / 服务工程 | **本模块** |

一句话：**`~/Software` 是给人用的，`~/Service` 是给程序用的。**

- `~/Service` 里的东西**不是"没有界面"**才在这儿 —— 而是**它被造出来就是为了被程序调用**
  （数据库 / 推理引擎 / 后台核心 / 一整套"服务工程"）。
- 本机目录的自我说明见 `~/Service/README.md`。

### `~/Service` 从 `unmanaged` 模块**移交**给了本模块

在此之前，`~/Service` 只是 `unmanaged`（未托管**软件**）的一个普通扫描根，被当成
"另一个 `~/Software`"列出——但那样**问错了问题**：对软件你问"留还是待清理"，
对服务你真正想知道的是 **"怎么启动、在不在跑、听什么端口"**。

所以 2026-10-17 起：

- `~/Service` **移出** `unmanaged` 的白名单（`defaultRoots()` 里已删除）；
- 由本模块**专门**接管，关注点从"归类为谁管"换成"生命迹象 + 启动方式"。

这条边界的现实证据：移交后 `unmanaged` 的候选数与"未托管"数各减 **2**
（就是 `~/Service/{funasr,faster-whisper}`），它们出现在本模块而不是「未托管软件」页。

### 为什么**不**按目录名判断"这是不是一个服务"

与 `unmanaged` 同一条教训的延续：**`~/Service` 里不一定都是服务**（可能混进构建目录、
单纯的数据目录、甚至误放的软件）。所以本模块**不认目录名**，只认**证据**：

- **在跑吗** → 由监听进程的 `exe` / `cwd` 现场判定（见 §4）；
- **怎么启动** → 由顶层脚本 / 可执行 / npm 脚本 / compose 文件现场探测（见 §3）。

两条证据都拿不到 → 归 `unknown`（"没线索"，需要你亲眼看看），而不是硬猜成服务。

## 2. 扫描范围：白名单 + 有界，绝不递归

来源：`src/modules/unmanaged-services/scan.ts` 的 `defaultRoots()`。

| 根 | 为什么 |
|---|---|
| `~/Service` | 面向**别的软件**的未托管服务的惯例位置；只取**下一层子目录** |

边界规则（与 `unmanaged` 同一套）：

- **绝不递归**（只列一层）；跳过隐藏项；每根上限 `MAX_PER_ROOT = 300` 项、
  最多遍历 `MAX_ITER_PER_ROOT = 1000` 条，超限**明确告警**而不是静默截断。
- 顶层文件（`README.md` 等）**不算候选**——服务是一个目录；符号链接目录也不跟随。
- 单目录内探测入口 / 配置的顶层条目上限 `MAX_PROBE_ENTRIES = 400`。

`SYSMGR_UNMANAGED_SERVICE_ROOTS`（冒号分隔的绝对路径）可**整体替换**根集合，
用于本机定制与测试。

## 3. 归类：证据优先，顺序即优先级

`classifyState()` 是纯函数，按下面的顺序判定；**任一步命中就停**：

| # | 判据 | `state` | 界面标签 | 含义 |
|---|---|---|---|---|
| 1 | 有进程在跑（`exe` 或 `cwd` 落在服务目录内） | `running` | 运行中 | 此刻活着的服务 |
| 2 | 探测到启动入口（脚本 / 可执行 / npm 脚本 / compose 文件） | `stopped` | 已停止 | 有入口，没在跑 |
| 3 | 以上都不命中 | `unknown` | 没线索 | 没在跑、也没探测到入口 —— 要你看一眼 |

**启动入口**（`detectEntrypoints()`，纯函数）由**只读顶层名字 + `package.json` 的 scripts**
推出，共五类：

| `kind` | 认什么 | 生成的命令 |
|---|---|---|
| `shell` | `*.sh` / `*.bash` | `bash <file>` |
| `python` | `*.py` | `python <file>` |
| `npm` | `package.json` 的 `scripts` 键 | `npm run <script>` |
| `docker` | `docker-compose.y*ml` / `compose.y*ml` / `Dockerfile` | `docker compose -f … up` / `docker build …` |
| `exec` | 其它顶层**可执行**文件（可执行位） | `./<file>` |

外加一个**弱提示** `looksLikeLauncher`（名字以 start/run/serve/main/app/api/launch/boot
开头，或含 serve/api）—— 只用来**排序**（把像入口的排在前面），**不是结论**。

> ⛔ **绝不执行任何东西**：不跑 `<bin> --version`、不解析脚本内容、不 source 任何文件
> ——那等于运行未知代码。命令只是"这么写大概能启动"的**提示**，不是承诺。

## 4. 实时推导的证据（一律不落库）

| 证据 | 来源 | 备注 |
|---|---|---|
| **启动入口** | 顶层文件名 + `package.json` 的 scripts | 见 §3；只读，不执行 |
| **运行态** | 监听进程的 `/proc/<pid>/exe` **与 `cwd`** | 见下 |
| **监听端口** | `ss`（`ports/model.ts` 的 `listListening`） | 与「端口」页同源 |
| **运行时** | 顶层有没有 `pyvenv.cfg`（本目录就是 venv，或某个子目录是） | 打「venv」标记，列出路径 |
| **配置 / 清单** | 顶层 `*.toml/*.yaml/*.ini/*.conf/.env/config*` 与 `requirements*.txt/pyproject.toml/…` | **事实**，不是结论 |
| **占用空间** | `du -s --block-size=1` | ⚠️ **按需**（`GET …/item?size=1`）；本机 `funasr` 6.3 GB 要几秒，界面给"计算大小"按钮 |

### 为什么"正在运行"必须同时看 `exe` 和 `cwd`

只看 `exe` 会漏掉**解释型服务**：`~/Service/funasr` 由 `.venv/bin/python` 启动，
`exe` 路径落在目录内（能认出来）；但一个直接 `python test.py` 起的服务，
`exe=/usr/bin/python`（系统解释器），**只有 `cwd` 落在服务目录里**才能认出来。

`cwd` 之所以敢用，是因为输入集合本来就只是**持有监听端口的进程**（不是所有进程），
所以不会因为"某个终端恰好停在那个目录"而误报。这与 `unmanaged` §4 同源。

## 5. 落库：一张稀疏挂靠表，只存推不出来的三样

```sql
CREATE TABLE unmanaged_service (
  id         INTEGER PRIMARY KEY,
  path       TEXT    NOT NULL UNIQUE,          -- 自然键：服务目录的绝对路径
  note       TEXT    NOT NULL DEFAULT '',      -- 用途备注（干嘛用的、由谁连它）
  start_hint TEXT    NOT NULL DEFAULT '',      -- 启动方式（自动探测不到时，人补的）
  project_id INTEGER REFERENCES project(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
```

只有三件事是**推不出来**的：

1. **用途备注**：干嘛用的、由谁连它。
2. **启动方式**：探测不到入口（如自定义命令、带参数、要走容器）时，人补一条。
3. **归属项目**：这个服务是从哪个项目来的。

**自动保持稀疏**：三列（`note` / `start_hint` / `project_id`）全空时 `upsertRecord()`
直接**删行**并返回 `null` —— 于是"撤销记录"就是"行消失"，不需要单独的删除语义。
`project` 被删除时 `ON DELETE SET NULL` 解除归属，**保留**备注。

与 `unmanaged`（自然键 `path`）、`port_claim`（`port+protocol`）、`desktop`（`path`）
**同一模式**。迁移 `005_unmanaged_service.sql`，**schemaVersion → 5**。

## 6. 本模块**只读观察**，不启停服务

这是刻意的取舍：`~/Service` 下的启动方式**千差万别**（脚本 / venv / 容器 / 自定义参数），
没有 `systemctl` 那样的统一、可逆、有兜底的控制面。所以：

- 本模块**不声明任何 `requiresRoot` 动作**，一个 `POST` 都只碰自己的 SQLite；
- 它**不替你启动 / 停止**任何服务 —— 这是"看清"的模块，不是"操作"的模块。

真要让某个服务常驻、可启停，正确做法是**做成用户级 systemd 单元** ——
那样它还会出现在「服务与单元」页（启停 / 日志 / 开机耗时都在那儿）。
这也是 `~/Service/README.md` 给的建议。

> 取舍理由与 `unmanaged` §6「sysmgr 不替你删文件」同源：**不可逆 / 不统一的动作，
> 决定权留在人手上**；模块负责把事实摆清楚。

## 7. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/unmanaged-services/inventory` | 服务清单（实时扫描 + 现场判定 + 库里用户知识）+ 统计 + 扫描范围 |
| GET | `/api/unmanaged-services/item?path=<绝对路径>[&size=1]` | 单项详情：入口、样例、配置/清单、同名项目提醒；`size=1` 才算占用空间 |
| POST | `/api/unmanaged-services/associate` | `{path, note?, startHint?, projectId?}`（省略的字段保持原值；三列全空 → 行被删） |
| DELETE | `/api/unmanaged-services/record?path=<绝对路径>` | 清除记录；**不做存在性校验**（给已删除目录的收尾用） |

路径用**查询参数**而不是路径段：候选都是含 `/` 的绝对路径，放进路径段会与路由的
"按段匹配"冲突（与 `/api/unmanaged/`、`/api/services/logs?unit=` 同一考虑）。

写入校验：`path` 必须绝对、无 `..`、**当前存在且是目录**；`projectId` 必须是存在的项目。

**本模块不声明任何 `requiresRoot` 动作** —— 与系统的关系**纯只读**。

## 8. 与相邻模块的关系

依赖方向（单向，不成环）：

```
unmanaged-services ──→ ports    取监听进程与端口（listListening）
unmanaged-services ──→ projects 读项目目录做同名提醒、校验归属项目存在性
```

比 `unmanaged → apps → ports → projects` 更浅。它与 `unmanaged` 是**并列**的两个模块，
彼此不 import，只共享同一条边界定义；`~/Service` 只归本模块。

## 9. 本机实测现状（2026-10-17）

`~/Service` 下两个服务，**都没在跑**（都与 `unmanaged.md` §10 的记录一致）：

| 服务 | `state` | 启动入口 | 运行时 | 大小 |
|---|---|---|---|---|
| `funasr` | `stopped` | `python test_openai_api.py` | 含 `.venv` | **5.9 GiB** |
| `faster-whisper` | `stopped` | `python test.py` | 含 `fwenv` | 436 MiB |

两者都是"**目录里含有 venv**"的形态（`.venv` / `fwenv`），所以都打「venv」标记；
`funasr` 顶层还有 `requirements.lock.txt`（依赖清单）。

> **"此刻没在跑"本身是一条信息**：这台机器上正在跑的东西大多是**被管理的**
> （systemd 单元 / pacman 服务）—— 与 `unmanaged.md` §10「66 个候选里只有 1 个在运行」同一结论。

## 10. 已知限制 / 未做

- **不做**：启停服务（§6）、执行任何东西（§3）、递归扫描、解析脚本内容推断启动方式。
- **未做**：反查 systemd，确认"它不是被某个单元托管的"——`~/Service` 的目录本就不该
  被单元引用，当前不额外查（若将来要，可加一条"疑似被单元引用"的提醒）。
- **未做**：猜测服务监听的**预期**端口（只报**实际**监听的端口，来自 `ss`）。
- **弱**：入口探测靠**文件名与 `package.json`**，命令只是提示；带参数 / 需要环境变量的
  服务要人补 `startHint`。
- **未做**：把"这个服务被哪个项目/程序消费"落库（当前只有 `note` 自由文本）。
