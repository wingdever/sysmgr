# unmanaged · pacman 之外的软件

> 一个页面回答：**这台机器上还有什么软件是 pacman 不认识的、谁在管它、我确认过吗。**

第一原则在本模块的落地最彻底：**发现实时、只落判断**。
候选清单每次现扫，路径 / 版本 / 可执行 / 关联全部现场推导；
数据库里只有一张**稀疏挂靠表**，存的是推不出来的三样东西。

## 1. 边界：这台机器上的软件只有三个格子

| 格子 | 真源在谁手里 | 谁管它 | 落库什么 | 归哪个模块 |
|---|---|---|---|---|
| **pacman 包**（含 AUR「外部包」） | 上游仓库 | pacman | 不落（现查）+ 你的标签 | `packages` |
| **项目** | **你自己**（源码 / 构建脚本） | 你 | ✅ 名字、描述、目录 —— 推不出来 | `projects` |
| **未托管软件** | **第三方**（成品 tarball / AppImage / SDK） | 没人 | 只落你的**判断** | 本模块 |

判据不是"是不是你写的"，而是 **「真源在谁手里」**：

- **项目**：源码是你的真源，成品是派生物，你会持续改它 → 必须整条落库。
- **未托管软件**：成品是别人给的，你这边只有**一份拷贝**，你不会去改它 →
  只有"要不要留"是用户知识。

> **「外部包」这个名字被 `packages` 占了**，指的是 `pacman -Qm` 的 foreign 包
> （Arch 社区说法，pacman **认识**它们）。所以本模块叫**未托管软件**，不叫外部包。

这条边界在**磁盘上**也有对应的落点（每个目录各带一份自我说明，**别让两边说法漂移**）：

| 目录 | 自我说明 | 定义 |
|---|---|---|
| `~/Software` | `~/Software/README.md` | 未托管软件 —— **消费者是「人」** |
| `~/Service` | `~/Service/README.md` | 未托管软件 —— **消费者是「别的软件」** |
| `~/Projects` | `~/Projects/README.md` | 从**源码开发和使用**的项目 |
| `~/build` | `~/build/README.md` | **构建 / 派生物**（删了能重建，不是软件） |

`~/Software` 是本模块的白名单扫描根。`~/Service` 曾是并列的第二个根，
但 **2026-10-17 起已移交** `unmanaged-services` 模块（见下）——它是**同一类东西**
（都是未托管软件，只差**消费者是谁**），但"给程序用的服务"要问的是
"怎么启动 / 在不在跑 / 听什么端口"，与"留还是待清理"不是同一个问题。
`~/Projects` 与 `~/build` **故意不在**白名单里：项目归 `projects` 模块
（未托管模块不该伸手进去），`~/build` 里是可重建的派生物、**根本就不是软件**。
所以"把东西从 `~/Software` 搬到 `~/Projects`"本身就是一次**分类声明**。

> **移交说明**：`~/Service` 从 `defaultRoots()` 里删除后，本模块候选数与"未托管"数各减 **2**
> （就是 `~/Service/{funasr,faster-whisper}`）——它们现在归
> [unmanaged-services](unmanaged-services.md)。两个模块**并列、互不 import**，
> 只共享同一条边界定义（判据 = 消费者是人还是别的程序）。

### 为什么不按目录名判断（本机的实测教训）

直觉是"`/opt` 下的东西是外部装的、`~/Software` 下的是我自己弄的"。**实测全错**：

- `/opt` 下 19 个目录，**17 个是 pacman（AUR）拥有的**：
  `/opt/google`←`google-chrome`、`/opt/QQ`←`linuxqq`、`/opt/flutter`←`flutter-bin`、
  `/opt/android-sdk`←`android-platform`、`/opt/comfyui`←`comfyui`、`/opt/bytedance`←`feishu-bin`…
  只有 `/opt/JLink_Linux_V966_x86_64` 与 `/opt/weflow` 是**真·无主**。
- `~/Software` 下 **14 个目录**（外加一份 `README.md`，顶层文件不会被扫成候选；
  旧版这里写"15 项"，是把 `README.md` 和目录混着数了），**没有一项归 pacman**，
  但混着三种东西：
  自装软件（`VSCode-linux-x64`、`Godot`、`AssetStudioModCLI_net9_linux64`）、
  **用户自己的源码**（`deepseek-harness`、`scrawler`、`llm`）、
  游戏与兼容层（`Games`、`PVZ`、`wine`、`XunLei`）；其中 `bin` 是入口目录（`linkfarm`）。
  （`webpage` 后来按这条边界搬去了 `~/Projects` —— 见 §10。）

按目录名猜会两头出错：**把 AUR 包当成"外部残留"**（还会诱导你去手删
`pacman -R` 才能正确处理的东西），**又把自己写的源码当成未托管软件**。
所以归属**必须现场问**（`pacman -Qo` / 项目表 / 符号链接目标），见 §3。

## 2. 扫描范围：白名单 + 有界，绝不递归全盘

来源：`src/modules/unmanaged/scan.ts` 的 `defaultRoots()`。

| 根 | `kind` | 为什么 |
|---|---|---|
| `~/Software` `~/Applications` `~/apps` `~/opt` `/opt` | `dir` | 手工安装的惯例位置；只取**下一层子目录**。`~/Service` 已移交 [unmanaged-services](unmanaged-services.md)（面向**别的软件**的服务，见 §1） |
| `~/.local/bin` `~/bin` | `bin` | PATH 目录；取**顶层可执行文件/符号链接**（软件真正在哪，看链接目标） |
| `~/Downloads` `~/Desktop` `~/Applications` `~/Software` | `appimage` | 顶层 `*.AppImage`（"下载完就没管过"的重灾区） |
| `~/flutter-sdk` `~/Android` `~/SDK` `~/STM32Cube` `~/STM32CubeMX` | `self` | **根本身即软件**（下载解压出来的 SDK） |

边界规则：

- **绝不递归**（每个根只列一层）；`~/flutter-sdk` 这类"根自身就是软件"的用 `kind="self"` 显式声明。
- 跳过隐藏项（`.` 开头）、跳过一个根最多 `MAX_PER_ROOT = 300` 项、
  最多遍历 `MAX_ITER_PER_ROOT = 1000` 个条目，超限**明确告警**而不是静默截断。
- **不跟随符号链接目录**（`dirent.isDirectory()` 对链接为 false）。
- 同一个路径可以有多个规格（`~/Software` 既是 `dir` 又是 `appimage`），
  对外按**路径合并**为一个根状态（`kind` 形如 `dir+appimage`），否则界面会重复显示。

`SYSMGR_UNMANAGED_ROOTS`（冒号分隔的绝对路径）可**整体替换**为一批 `dir` 根，
用于本机定制与测试。

## 3. 归类：证据优先，顺序即优先级

`classify()` 是纯函数，按下面的顺序判定；**任一步命中就停**：

| # | 判据 | `kind` | 界面标签 | 去哪看 |
|---|---|---|---|---|
| 1 | `pacman -Qo <path>` 有归属（含 AUR） | `pacman` | pacman | `packages` 模块 |
| 2 | 命中已登记项目的目录（等于或**位于其下**，取**最长前缀**） | `project` | 项目 | `projects` 模块 |
| 3 | `bin` 候选的**链接目标**里有 `/node_modules/`、`/pipx/venvs/`、`/share/uv/`、`/.cargo/`、`/flatpak/` | `toolchain` | 管理器 | pacman 之外的管理器 |
| 4 | 目录**本身**是 Python 虚拟环境（顶层有 `pyvenv.cfg`） | `venv` | 虚拟环境 | 不是软件本体；**不可搬动**（见下），删了可重建 |
| 5 | 目录内容**几乎全是符号链接**（探测前 50 项，≥2 且全为链接） | `linkfarm` | 入口目录 | 不是软件本体（如 `~/Software/bin`） |
| 6 | 以上都不命中 | `unmanaged` | 未托管 | **本模块的主角** |

第 3 条的实例（本机 `~/.local/bin`）：`js-beautify`→npm、`hf`→pipx、
`python3.13`→uv、`tokio-console`→cargo。**链接目标自己就写明了"谁装的"**，
这是可推导的事实，不需要人填。

第 4 条（`venv`）为什么必要：`~/Software` 这类"面向软件"的目录里，很容易**直接摆着一个
虚拟环境**（`~/Software/vllm_env` 就是）。虚拟环境的 `bin/` 入口脚本与 shebang
**写死了绝对路径**，所以「把它移到 `~/Software` 去」对它**永远不是答案** ——
它必须有自己的一格，否则会一直被当成"一份可以整理位置的未托管软件"。
判据只看 `pyvenv.cfg`（名字不限：`.venv` / `venv` / `fwenv` / `vllm_env` …），
且**隐藏项也算**（最常见的名字恰恰是 `.venv`）。
另外，目录里**含有** venv 的会打「含虚拟环境」标记（本机 `/opt/comfyui` 就是这种形态），
但归类仍由上面的顺序决定 —— 标记只是事实，不是结论。

> **实测坑（已修）**：`pacman -Qo` 对**目录**会打印带尾斜杠的路径
> （`/opt/google/ is owned by google-chrome …`），而调用方用的是不带斜杠的路径。
> 不做归一化，`/opt` 下全部 17 个 AUR 目录都会被判成"未托管"——
> 本模块刚接通时正是这样，修在 `apps/model.ts` 的 `parsePacmanOwners()`。

## 4. 实时推导的证据（一律不落库）

| 证据 | 来源 | 备注 |
|---|---|---|
| **版本** | `resources/app/package.json` → `package.json` → `app/package.json`；AppImage 取**文件名**里的版本号 | ⛔ **绝不执行 `<bin> --version`**（等于运行未知二进制）。推不出就大方显示"推不出来" |
| **入口** | `~/Software/bin` 之类**入口目录**里的符号链接（`code → VSCode-linux-x64/bin/code`）+ `.desktop` 的 `Exec` | 复用 `apps` 的 `loadLaunchers()`；这与 `apps` 模块用 `installRoot(exec)` 得到的是**同一个目录** |
| **正在运行** | 监听进程的 `/proc/<pid>/exe` **与 `cwd`** | 见下 |
| **监听端口** | `ss`（`ports/model.ts`） | 详情页显示 |
| **占用空间** | `du -s --block-size=1` | ⚠️ **按需**：`GET …/item?size=1` 才算（`~/flutter-sdk` 要几秒），界面给"计算大小"按钮 |
| **内容快照** | 顶层条目样例 + 源码标记 + `bin/` + `*.exe` | 让人一眼判断"这是什么"，不必开终端 |

### 为什么"正在运行"必须同时看 `exe` 和 `cwd`

只看 `exe` 会漏掉**解释型软件**：sysmgr 自己的进程是 `exe=/usr/bin/node`，
但 `cwd=/home/wing/Projects/sysmgr` —— 只按 exe 判的话它永远"没在运行"。

`cwd` 之所以敢用，是因为输入集合本来就只是**持有监听端口的进程**（不是所有进程），
所以不会因为"某个终端恰好停在那个目录"而误报。

## 5. 落库：一张稀疏挂靠表，只存推不出来的三样

```sql
CREATE TABLE unmanaged (
  id         INTEGER PRIMARY KEY,
  path       TEXT    NOT NULL UNIQUE,          -- 自然键：绝对路径
  verdict    TEXT    CHECK (verdict IN ('keep','cleanup')),  -- NULL = 尚未定论
  note       TEXT    NOT NULL DEFAULT '',
  project_id INTEGER REFERENCES project(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
```

只有三件事是**推不出来**的，因此才落库：

1. **确认**：`keep`（保留）/ `cleanup`（待清理）。**没有行 = 未确认**，不需要"unknown"值。
2. **用途备注**：干嘛用的、从哪下载的、更新地址。
3. **归属项目**：这个东西属于 / 来自哪个项目。

**自动保持稀疏**：三项（`verdict` / `note` / `project_id`）全空时 `upsertRecord()` 直接
**删行**并返回 `null` —— 于是"撤销确认"不需要单独的删除语义，行消失即回到未确认。
`project` 被删除时 `ON DELETE SET NULL` 解除归属，**保留**结论与备注。

与 `port_claim`（自然键 `port+protocol`）、`desktop`（自然键 `path`）**同一模式**。

## 6. sysmgr **不替你删文件**

`verdict='cleanup'` 只是"**我确认这是残留**"的记录，**不是删除指令**。
删除由你自己做。

理由：这跟启停 systemd 单元**不是同一个风险等级**。单元控制可逆、有 systemd 兜底；
删用户数据不可逆，而且"这个目录里哪些是软件本体、哪些是你的产出、哪些是配置"
的判断力在你手上，不在 sysmgr 手上。

## 7. 源码启发式：**弱信号**，只作提示

`sniffDir()` 会给出 `looksLikeSource`，命中标记（`.git`、`package.json`、`tsconfig.json`、
`go.mod`、`Cargo.toml`、`pyproject.toml`、`README.md`+…）。

**实测（2026-10-16 重测，当时 57 个候选）**：`looksLikeSource=true` 的有 **7 个** ——
3 个是未托管候选，另 4 个已被 pacman 归位（`android-studio`、`comfyui`、`flutter`、
`waydroid-script`）。后者无害：**归类顺序里 pacman 在前，启发式根本轮不到它们**。

未托管那一侧的账（`~/Projects` 不在扫描范围内，本仓库自己不在其中）：

| 目录 | 启发式 | 实际是什么 |
|---|---|---|
| `~/Software/deepseek-harness` | ✅ 命中 | `package.json` + `tsconfig.json` + `README.md` —— 确实是源码 |
| `~/Software/Dell-G15-5530-fan-controller` | ✅ 命中 | `.git` + `README.md` —— 确实是源码（2026-10-16 从 `~/Service` 搬来） |
| `~/flutter-sdk` | ⚠️ 命中（**误报**） | 自带 `.git` 的**上游**检出 —— 作者不是你 |
| `~/Software/llm` | ❌ 漏报 | 三个子目录（`harness` `llama-cpp` `vllm`），没有任何标记 |
| `~/Software/scrawler` | ❌ 漏报 | 只有 `main.py` |
| `~/Software/ai-harness` | ❌ 漏报 | **空目录**（0 项） |

一句话账：**命中 2 个真的、误报 1 个、漏报 3 个** —— recall 低，precision 也不高。
（旧版这里写的是"共 5 个只认出 2 个"，且把已搬走的 `~/Software/webpage` 算在里面；
`webpage` 现在归 `~/Projects`，已不在候选里。）

所以：**启发式只用来排序和提示**，`登记为项目`按钮对**所有目录候选**都开放。
"这是你的项目"这件事，只有你知道。

## 8. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/unmanaged/inventory` | 候选清单（实时扫描 + 归类 + 库里结论）+ 统计 + 扫描范围 |
| GET | `/api/unmanaged/item?path=<绝对路径>[&size=1]` | 单项详情：入口、内容样例、监听端口、同名项目提醒；`size=1` 才算占用空间 |
| POST | `/api/unmanaged/verdict` | `{path, verdict:"keep"\|"cleanup"\|null}`（`null` = 撤销） |
| POST | `/api/unmanaged/associate` | `{path, projectId?, note?}`（省略的字段保持原值） |
| POST | `/api/unmanaged/register-project` | `{path, name?, description?}` → 写 `project` 表；重名 409 |
| DELETE | `/api/unmanaged/record?path=<绝对路径>` | 清除记录；**不做存在性校验**（给已删除目录的收尾用） |

路径用**查询参数**而不是路径段：候选都是绝对路径、含 `/`，放进路径段会与路由的
"按段匹配"冲突（与 `/api/services/logs?unit=` 同一考虑）。

写入校验：`path` 必须绝对、无 `..`、**当前存在**（拼错或已删除的目录会被拒绝，
避免挂靠表变成垃圾堆）；`verdict` 只接受三个值。

**本模块不声明任何 `requiresRoot` 动作** —— 它的写操作只碰自己的 SQLite 与 `project` 表，
与系统的关系纯只读。

## 9. 与相邻模块的关系

依赖方向（单向，不成环）：

```
unmanaged ──→ apps     复用 installRoot() / resolveOwners() / loadLaunchers()（与 desktops → apps 同向）
unmanaged ──→ ports    取监听进程与端口
unmanaged ──→ projects 读项目目录用于归类；写 project 表用于「登记为项目」
```

「登记为项目」是唯一的**跨模块写**，与 ports 模块"采纳项目建议"走的是同一条既有路径。
登记后该路径立即被归类为 `project`，自动从未托管清单里退出。

## 10. 本机实测现状（2026-10-17）

扫描耗时 **~100ms**（含 `pacman -Qo` 批量归属）。**66** 个候选
（`~/Service` 已于 2026-10-17 移交 [unmanaged-services](unmanaged-services.md)，其 2 个条目不再计入；
对照 2026-10-16 的 57 个，多出来的主要是 `~/.local/bin` 里新出现的管理器入口）：

| `kind` | 数量 | 说明 |
|---|---|---|
| `unmanaged` | **28** | 要你判断的就是这批 |
| `pacman` | 17 | 全是 `/opt` 下的 AUR 包（`android-studio` `flutter-bin` `comfyui` `linuxqq` …） |
| `toolchain` | 20 | `~/.local/bin` 里的 npm / pipx / uv / cargo 入口（2026-10-16 记的是 9 个） |
| `linkfarm` | 1 | `~/Software/bin`（3 个符号链接的入口目录） |
| `venv` | **0** | 本机没有"根的直接子项就是一个 venv"的情形。这条规则是给"面向软件"的目录上的**护栏**（如 `~/Software/vllm_env`），不是 venv 本身。全机 `containsVenv=true` 共 **3** 个：`~/Service/{funasr,faster-whisper}`（已归 unmanaged-services）与 `/opt/comfyui`（后者是 pacman 包，标记只是信息） |
| `project` | **0** | 本仓库自己已从 `~/Software` 搬到 `~/Projects`，而 `~/Projects` **不在白名单里** —— 按设计，项目归 `projects` 模块，`unmanaged` 不该伸手进去 |

> 最后一行是这条边界的**活证据**：把 sysmgr 搬进 `~/Projects` 之后，它立刻从候选清单里
> 消失了（候选数因此少了一个，`project` 归 0），而它本来也没被算进"未托管"。
> **移到哪，决定了它归谁管。**

28 个"未托管"里：`VSCode-linux-x64`（v1.140.0，从 `resources/app/package.json` 推出来）、
`Godot`、`flutter-sdk`、`Android`、`Games`、`PVZ`、`wine`、`XunLei`、
`~/Downloads` 里两个 AppImage（`ZCode-3.14.3`、`BaoFlashBrowser-1.1.1`）、
`codebase-memory-mcp`（271 MB 单文件二进制）、`hermes` …
（原先把 `~/Service` 的两个 `funasr`（5.9G）、`faster-whisper`（436M）也算在这里，
它们已在 2026-10-17 移交给 [unmanaged-services](unmanaged-services.md)。）

**66 个候选里只有 1 个在运行**：`/opt/QQ`（归类 `pacman`）—— 也就是说
**28 个"未托管"候选里此刻一个都没在运行**，"只看运行中"这个筛选在本机几乎是空的。
这本身就是一条信息：**这台机器上正在跑的软件基本都是被管理的。**
（`~/Projects/sysmgr` 自己也曾出现在这里 —— 它当时是唯一的 `project` 候选，
**只看 `exe` 判会漏掉它**（`exe=/usr/bin/node`），正是靠 `cwd` 才认出来。见 §4。）

## 11. 已知限制 / 未做

- **不做**：替你删文件、执行 `<bin> --version`、递归全盘扫描、破解 Windows 程序的版本。
- **不做**：GUI 检测（判断"这个目录里是个图形程序"要靠 `.desktop` 关联，
  纯 CLI 工具没有 `.desktop`，所以不拿它当判据）。
- **弱**：源码启发式 recall 低（§7），游戏 / wine 目录无法归类（一律 `unmanaged`，
  靠人判断）。
- **未做**：`flatpak` / `pipx` / `npm` 的**自己的清单**（`flatpak list` 等）——
  本机量很小（flatpak 1 个：`net.winegame.qaxbrowser.flash`；pipx 1 个：
  `huggingface-hub`；npm 全局 3 个：`agent-browser` / `electron-fix` / `js-beautify`），
  当前靠 `~/.local/bin` 的链接目标反推，够用；等数量上来了再说。
- **未做**：`~/Projects`、`~/Codes` 等**项目**位置的白名单（那里应当归 `projects` 模块，
  不是未托管软件）。
- **未做**：批量算大小（一次点一行，避免几十次 `du` 把页面拖死）。
