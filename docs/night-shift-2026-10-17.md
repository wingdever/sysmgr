# 夜班报告 · 2026-10-17

> 早上先读这一个文件。
> 分支 `night/2026-10-17`，基线 `main@65d76ab`（今晚开工前的原样快照）。
> 复查：`cd ~/Projects/sysmgr && git log --oneline main..night/2026-10-17`，
> 或看 `git diff main` 的全部改动。

## 一行摘要

**新增一个只读的 `storage` 模块（磁盘/分区/挂载/目录占用）并顺手把家目录勘探清楚 ——
家目录 285 GiB，占根分区已用的约 76%，而前十名里有六个是"工具/运行时的数据"，不是你的资料；
另外修正了 7 份文档的"说法 vs 现实"漂移，并写下 Python/CUDA 分层设计。**

## 0. 守则核对（今晚**没有**碰的东西）

| 约束 | 结果 |
|---|---|
| `sudo` / `/etc` 改动 / 装包 / systemd 单元改动 | **全程未做**（探未挂载分区需要 root，已改为**交给你执行**，见 §待你决定 1） |
| **不重启运行中的 sysmgr 服务** | ✅ PID `1105551` 与 `ActiveEnterTimestamp 13:55:22` **整晚未变**；它仍加载 7 个模块（旧代码） |
| 删除 / 移动仓库以外的文件 | **未做**（`~/` 下只**改**了文档，见 §改了什么 3） |
| 下载 > 100 MB | **未做**（今晚全程零下载） |
| 磁盘剩余 < 15 GB 就硬停 | 全程 **45 G**（90%），远高于硬停线 |
| 定性判断只写提案 | ✅ 家目录文档里只做**事实性**修改；所有"该不该删/该怎么归类"都在 §待你决定 |

> 验证手法说明：为检验新模块，我另起了**两个临时实例**（端口 5198/5199，各自的 `/tmp/opencode/*.db`），
> 验完**已杀掉**；`127.0.0.1:5180` 上运行中的服务**未被触碰**。

## 1. 改了什么（逐条 + 验证）

四个提交，一条一件事：

> 说明：①~⑥ 为夜班定稿时的提交；⑦⑧ 是在本报告定稿**之后**补做的模块，随各自提交一并落库。

### ① `65d76ab` baseline — 给仓库兜底（P0）
`git init -b main` + 基线提交（115 文件，**不含 `node_modules`**）+ 建分支 `night/2026-10-17`。
**验证**：`git log` 有基线；`git status` 干净那一刻即"今晚开工前的原样"。

### ② `64f9393` 夜班报告骨架 — 本文件的前身
**验证**：文件存在、可从基线 diff 出来。

### ③ `850ecd9` 文档漂移审计（P1）— 7 份文档 + 2 处代码注释
把文档里"**说法 vs 现实**"不一致的数字/描述逐条对齐到实测。改的都是**事实性**内容：

```
 docs/api.md                   | 24 +++++-----
 docs/apps.md                  |  5 ++--
 docs/architecture.md          |  4 ++--
 docs/database.md              |  2 +-
 docs/desktops.md              | 17 +++++----
 docs/dev-status.md            | 19 +++++----
 docs/services.md              | 11 +++++---
 docs/unmanaged.md             | 38 +++++++++---------
 src/modules/apps/model.ts     |  2 +-
 src/modules/packages/graph.ts |  2 +-
```

其中较重的几处：包数 1383→**1366**、孤儿 35→**17**、外部 54→**36**、依赖图概览
（总 1366 / 边 7312→**7313** / 无反向依赖 247→**230** / glibc 版本）、`NoDisplay` 98/193→**98/194**、
desktop 解析 176/63ms→**194/~70ms**、单元 880(501/379)→**875(501/374)**、失败 4→**2**、
瞬时单元 602→**597**、迁移示例 `002`→**005**、`venv` 补进 kinds 列表、
`unmanaged.md` §7 召回率一节**重写**（命中 2 真 / 误报 1 / 漏报 3）。

**验证**：`tsc --noEmit` 干净；`node --test tests/` **137 通过**；文档内链全解析（脚本核对，0 坏链）。

### ④ `f2d73c4` 新模块 `storage` + 家目录勘探（P2，**今晚的主要产出**）
新模块**全只读、无表、无特权、不改 `core/`**：

- `GET /api/storage/disks` — `lsblk`，**含 `df`/`findmnt` 看不见的未挂载分区**（本机 3 个 ext4 / 788.8 GiB）；
- `GET /api/storage/mounts` — `findmnt` + 用量，**按 df 口径重算**（弃用它自带的 `USE%`：本机 85% vs 90%）；
- `GET /api/storage/usage?path=…` — `du` **一层**、**不跨文件系统**、路径含空格不切错、
  **超时给部分结果**（`partial`）、**同一时刻只允许一次**（409）。
- 前端 `web/modules/storage.{js,css}`：磁盘概览卡片 / 块设备树（未挂载高亮）/
  挂载点表（伪文件系统可折叠）/「谁在吃盘」可点进目录。
- 「加模块只改 `src/app.ts`」这条不变量**保住了**：三个命令的路径在**模块内**读
  `SYSMGR_LSBLK` / `SYSMGR_FINDMNT` / `SYSMGR_DU`。

**验证**（14 个新测试 + 临时实例实测）：
`tsc --noEmit` 干净；`node --test tests/` **137 → 151 全通过**；
实测 `disks` 报 2 盘 / 12 分区 / 9 未挂载（1.87 TB，按文件系统拆：ntfs 4 · ext4 3 · vfat 1 · 无 1）；
`mounts` 报 27 个挂载点而**真实文件系统只有 2 个**（`/` 89.4%、`/boot/EFI` 8.7%）；
`usage` 统计 `~` 得 **285.2 GiB**，与同刻 `du -xsh ~` 的 **286G** 交叉一致；
`path` 五种非法输入（空/相对/`..`/不存在/非目录）与 `limit` 越界**逐个验过**返回码；
并发第二次请求正确返回 **409**；用一个**假 `du`**（中途退出、无合计行）验过 `partial` 分支
（子项相加兜底 4096+5000=9096）。

> ⚠️ **要你重启才生效**：运行中的服务仍跑旧代码，`/api/storage/*` 与「磁盘与存储」页
> **重启后**才会出现。命令：`systemctl --user restart sysmgr.service`

### ⑤ `4097b68` Python / CUDA 分层设计（P3）
新增 `docs/python-nvidia.md`。**验证**：文档内链全解析；结论全部有实测支撑（见 §新发现 3、4）。

### ⑥（本节所在提交）本报告定稿
**验证**：文档内链全解析。

### ⑦（报告定稿**之后**追加，本提交）`unmanaged-services` 模块 — `~/Service` 下的未托管服务
把 `~/Service` 从 `unmanaged` 的扫描白名单里**移交**给新模块（判据是"消费者是谁"：
`~/Software` 是给人用的 → `unmanaged`；`~/Service` 是给**别的程序**用的 → 本模块）。
新模块**全只读、只观察不启停**：

- `GET /api/unmanaged-services/{inventory,item}` + `POST .../associate` + `DELETE .../record`；
- 「在跑吗」→ 监听进程的 `exe` **与** `cwd` 现场判定（解释型服务靠 `exe`，直接跑脚本的靠 `cwd`）；
  「怎么启动」→ 顶层脚本 / 可执行 / `package.json` scripts / compose 文件现场探测；
  两条都拿不到 → `unknown`（不硬猜）；
- ⛔ **绝不执行任何东西**（不跑 `<bin> --version`、不解析脚本内容）；不声明任何 `requiresRoot`
  （`~/Service` 的启动方式千差万别，没有 `systemctl` 那样统一可逆的控制面）；
- 稀疏挂靠表 `unmanaged_service(path → note/start_hint/project_id)`，三列全空即删行；
  迁移 `005_unmanaged_service.sql`（schemaVersion → **5**）；仍只改 `src/app.ts` 注册，不碰 `core/`。

**验证**：`tsc --noEmit` 干净；`node --test tests/` **151 → 172 全通过**（新模块 21 个 + 原 `unmanaged` 用例改 1）；
实测 `unmanaged` 候选 **68 → 66**、未托管 **30 → 28**（差的正是 `~/Service/{funasr,faster-whisper}`）；
本模块现测 **2 个、全 `stopped`**（`funasr`：`python test_openai_api.py`、5.9 GiB；
`faster-whisper`：`python test.py`、436 MiB）。
> ⚠️ 同样**要重启才生效**：`systemctl --user restart sysmgr.service` 后新页与新接口才出现。

### ⑧（报告定稿**之后**追加，本提交）`processes` 模块 — 本机进程
看"这台机器上**现在有哪些进程**、谁起了谁、吃多少 CPU / 内存"。**全只读、无表、无特权、
不结束任何进程**：

- `GET /api/processes/list`（全机快照 + 统计 + 两个排行榜）·
  `GET /api/processes/item?pid=…`（详情：说明〔仅 PID 1 `systemd` / PID 2 `kthreadd`〕/
  命令行 / 工作目录 / 可执行文件 / 监听端口 / 祖先链 / 直接子进程）；
- 前端是 **master–detail**：**左栏列表 / 进程树**（可切换）、**右栏详情**，两栏各自内部滚动、
  高度自适应当前视口 —— 点一行详情**就地出现在右栏**，**不用滚到页面底部**（窄屏自动单栏、
  详情在上）；两栏之间的分隔线**可拖动**调右栏宽度（**双击复位**、`←`/`→` 微调），
  宽度记在 `localStorage`；
- 数据源是 `/proc`（+ `/etc/passwd`），`exe`/`cwd` 只在详情读；唯一命令是
  `getconf CLK_TCK`（缓存）。CPU% 是**生命周期平均**（同 `ps` 默认口径），
  多线程**可 > 100%**；
- **进程短命 → 连表都不建、连迁移都没有**（schema 仍第 5 版）；只改 `src/app.ts` 注册。

**验证**：`tsc --noEmit` 干净；`node --test tests/` **172 → 191 全通过**（新模块 19 个）；
实测一次 `listProcesses()` **~11ms / ~440 个进程**（其中约 290 个内核线程），
`clk_tck=100`；采样还捞到 3 个僵尸（speech-dispatcher 遗留）。
> ⚠️ 同样**要重启才生效**：`systemctl --user restart sysmgr.service` 后「进程」页与新接口才出现。

## 2. 改了什么（仓库**以外**，不被 git 记录，所以逐条列出）

`~/` 下六份 README 与配置**今晚允许改**；我改的都是**事实性**内容，逐条 before → after：

| 文件 | 改前 | 改后 | 依据 |
|---|---|---|---|
| `~/readme.md` | `~/Projects` **48G**（两处） | **44G** | 实测（当时） |
| `~/readme.md` | `~/Service` **6.4G** | **6.1G** | 实测 |
| `~/readme.md` | funasr **6.0G** | **5.9G** | 实测 |
| `~/readme.md` | （无此行） | 新增一行：**磁盘/未挂载分区/谁在吃盘 → 「磁盘与存储」页** | 今晚新增了该模块 |
| `~/readme.md` | 页面清单无「未托管服务」 | 新增一行：**`~/Service` 下的未托管服务 → 「未托管服务」页** | 本提交新增了该模块 |
| `~/Software/README.md` | 归类列表缺 `venv` | kinds 补上 **`venv`** | 扫描规则早已支持，文档漏了 |
| `~/Service/README.md` | funasr **6.0G** | **5.9G** | 实测 |
| `~/Service/README.md` | 「与 sysmgr 的关系」指向「未托管软件」页 | 改指**独立的「未托管服务」模块**（只读观察，不许启停） | 本提交把 `~/Service` 移交给该模块 |
| `~/Projects/README.md` | "只有 `asr` 是 git 检出" | "**`asr` 与 `sysmgr`**"（后者今晚 `git init`） | 今晚的事实 |

> **没有**给这些文档再添新数字（数字当场就过期 —— 这正是今晚审计的教训）。
> 复核：六份 README **59 条内链 / 0 坏链**，代码围栏全部成对。
> **注意**：`~/readme-2026-08-11.md` 是**冻结的原始 `du` 转储**，**故意没动**。

## 3. 新发现

1. **家目录 ≈ 285 GiB，占根分区已用（376 GiB）的约 76%。**
   而排行榜前十里有**六个是"工具/运行时的数据与缓存"**，不是资料：
   `Steam 34.0G`、`.cache 25.6G`、`.gradle 14.8G`、`.config 10.6G`、`.espressif 8.9G`、`.android 6.9G`。
2. **全机最大的单个东西是 `~/.local/share/Steam` 34.0 G**（游戏本体 + Proton 运行时）——
   而 `~/readme.md` 的现状地图里**一次都没提过它**。⚠️ 它不是缓存：**存档在 `steamapps/compatdata`**。
3. **`du` 的硬链接去重是"按单次调用"算的** —— 同一次调用里一个 inode 只算一次，
   分两次调用则各算一次。实测：`du -shc ~/Projects ~/Software` 得 **75G**，
   分两次跑得 **78G**（**差 3 GiB**）。**这 3 GiB 恰好就是 `asr`(cu130) ↔ `vllm`(cu130)
   共享的那份 CUDA 库**（跨 `~/Projects` ↔ `~/Software`）。
   → **教训：两次单独测出来的目录大小不能相加。**
4. **`findmnt` 自带的 `USE%` 与 `df` 差 5 个百分点**（本机同一个 `/`：85% vs 90%），
   差的是 ext4 保留块。→ 已让 `storage` **按 df 口径重算**，全项目统一到一个数。
5. **`nvme0n1` 上 3 个未挂载的 ext4 分区共 788.8 GiB**（`p2 282.6 / p3 297.5 / p4 208.7`），
   `/etc/fstab` 里一个都没挂。`df` **完全看不见**它们 —— 这就是 `storage` 用 `lsblk` 的理由。
   内容未知（要 root），**探它们的命令见 §待你决定 1**。
6. **归档与解压目录并存**（实测）：`~/Embeds/xiaozhi-esp32.tar`（0.88 G）挨着已解压的
   `xiaozhi-esp32`（1.4 G）；`~/Codes/chrome-ext-ima.zip` 挨着 `chrome-ext-ima/`；
   `~/Downloads` 里两个 VSCode 安装包（0.33 G ×2）挨着 `~/Software/VSCode-linux-x64` 这个成品。
7. **`~/KnowledgeBase`(16G) / `~/Embeds`(3.2G) / `~/Codes`(3.0G) / `~/Workspace`(0.8G)
   没有定义**（readme 给了大小但没给"格"）。实测内容：KnowledgeBase = 研究/资料类；
   Embeds = 嵌入式素材；Codes = **混着源码项目、素材与归档**；Workspace = 练手项目。
8. **`pyvenv.cfg` 里的版本会骗人**：`~/Service/faster-whisper/fwenv` 写 `version = 3.14.6`，
   实际 python 是 **3.14.8**（venv 记的是**创建时**的基础解释器，pacman 升级后不更新）。
   → 判断真实版本要**直接跑 `python -V`**。
9. **`.cache/yay` 3.3 G 是 40 个 AUR 的 `makepkg` 构建现场** ——
   按 `~/build/README.md` 的判据，这类东西**本该在 `~/build`**：规则与实际位置**打架**了。
10. **一个真问题（非修辞）**：`fwenv`（CTranslate2）与 `sherpa_env`（sherpa-onnx `+cuda`）
   都要在 GPU 上跑，但**都没有 `nvidia-*` wheel** —— 它们的 cuBLAS/cuDNN 从哪来？
   可能自带（`ctranslate2.libs/`、`sherpa_onnx/lib/`），也可能 `dlopen` 系统库（本机**没有**）。
11. **`asr`(cu130) ↔ `vllm`(cu130) 的 nvidia wheel 版本号一字不差**（cublas 13.1.1.3、
   runtime 13.0.96、nvjitlink 13.4.92 …），而 `minimind`(cu132)、`funasr`(cu124)
   **一个字节都共享不了**。→ **去重天花板由"torch+CUDA 组合是否一致"决定**，不由工具决定。
12. **`~/.config` 有 10.6 G**，其中 `Code 3.2G`、**`QQ 2.6G`（聊天记录，是数据不是缓存）**、
   `LarkShell 1.0G`、`mozilla 0.9G`。`.local/share` 36.8 G 里 34.0 G 是 Steam。

## 4. 待你决定

> 下面**全是提案**。sysmgr **不会**替你删任何东西。

**0. 重启 sysmgr 服务**（否则今晚的新模块看不到）
```bash
systemctl --user restart sysmgr.service
```

**1. 三个未挂载分区里是什么**（需要 root，只能你来）
```bash
for p in 2 3 4; do
  sudo mkdir -p /mnt/probe$p && sudo mount -o ro /dev/nvme0n1$p /mnt/probe$p \
    && echo "== p$p: $(ls -A /mnt/probe$p | head -5 | tr '\n' ' ')" \
    ; sudo umount /mnt/probe$p
done
```
⚠️ **只读挂载**，看完就卸。**确认内容之前，别格式化、别写** —— 788 GiB 里可能是旧数据备份。
（同盘另有 29.8 G swap 在用；`nvme1n1` 上 6 个分区是 **Windows**，那些"未挂载"不是空闲空间。）

**2. `~/Downloads` 25 G 的"已被消费"清单**（提案 A）
证据：归档与解压目录并存、安装包与成品并存。候选（**约 2.7 GiB**，仅供参考）：
两个 `code-stable-x64-*.tar.gz`、`TRAE-linux-x64.tar.gz` + `TRAE_CN-linux-x64.deb`、
`Dwarves.Glory...zip`。**其余 70 多项我没动、也没建议**（`Seer 9.8G`、`Games 2.1G` 等看着像收藏）。
→ 要不要我做一份**带"消费证据"的逐项清单**给你过？

**3. 给 `KnowledgeBase` / `Embeds` / `Codes` / `Workspace` 一个定义**（提案 C，三选一）
1. 新增一格「**资料**」（给人读/看的材料，不是软件、不是项目、不是数据）；
2. 按现有判据**拆散**：源码 → `~/Projects`、素材/固件 → `~/models` 或 `~/Software`、归档 → 清；
3. **明说"就是杂物间"**并写进 `~/readme.md`（也是一种定义，成本最低）。

**4. Python / CUDA 的六条提案**（见 `docs/python-nvidia.md` §4）
A 收敛 torch/CUDA 组合（收益最大/风险也最大）· B 维持现状+清单纪律 · C 明确写下"不装系统 CUDA" ·
D 系统 python 只用 pacman（PEP 668）· E 认清 `UV_TORCH_BACKEND` 只管**新建**环境 ·
F 6 GiB VRAM 决定这些服务只能**串行**。**要你逐条裁。**

**5. 冗余归档**（提案 D）：`Embeds/xiaozhi-esp32.tar` 0.88G、`Codes/chrome-ext-ima.zip`、
`Codes/sherpa-onnx-kws-...tar.bz2` 32M —— 都是"解包后还留着"的副本。

**6. `.cache/yay` 3.3 G 与 `~/build` 规则冲突**（提案 E）：要不要把 yay 的构建目录**指到 `~/build`**？

**7. 一条遗留记录**：`unmanaged` 表里 `#1 /home/wing/Software/VSCode-linux-x64`
的结论是 `keep`，但该目录**现在还在**（`keep` 是我核过的结论，不是待清理）。要不要动它？
（默认**不动**。）

**8. 特权助手仍未安装**（与今晚无关，但一直待办）：`sudo bash ~/Projects/sysmgr/deploy/install-agent.sh`
—— 在此之前 **system 范围**的启停返回 503（按钮置灰），user 范围正常。

**9. 浏览器过一遍 UI**：我看不了浏览器。请打开 <http://127.0.0.1:5180>（**重启后**）
把「磁盘与存储」页点一遍：卡片、块设备树、伪文件系统开关、以及「谁在吃盘」的**进入/上一级**。

**10. 两个可选小动作**：去重扩到 `~/sherpa_env`（536M）；`sudo rm -rf /var/cache/pacman/pkg/download-*`（16 个 root 权限的临时目录）。

## 5. 还能做什么（我**没有**自己开工的单子）

按"这台机器真实的痛点"排序（P4 是提案，**没做**）：

- **Phase 3 的其余只读模块**：`network`（接口/路由/防火墙——本机**无防火墙**，这条可能反而重要）、
  `journal`（日志，现 467 M）、`hardware`（温度/风扇——这台是笔记本，风扇脚本在 `~/Software` 下）。
- **把"边角事实"接进已有模块**：`.cache/yay` 该不该算 `~/build`（见待你决定 6）；
  `~/models` 已在 `HF_HOME` 里，但 `~/models/raw` 是**手工**归位的，可以做成一个"归位清单"。
- **未挂载分区**：确认内容后，`storage` 可以加一格"数据盘建议挂载点"——但那属于**判断**，
  得先有 §待你决定 1 的结果。
- **`~/readme.md` 的现状地图**：它现在只有"格"，没有"谁来查"。可以考虑把它变成
  **指向 sysmgr 各页**的索引（今晚已加了一行，但整体还是手写表格）。
- **把 `storage-audit` 的结论变成"可复查"**：给它加一个 `tools/` 脚本，
  一条命令重跑本次勘探（避免下次又从零开始）。

## 6. 一句话交底

今晚**代码只加了一个只读模块**（+14 测试，151 全绿），**唯一需要你动手的是重启服务**；
其余全是**看清楚**：家目录 285 GiB 里有多少是"工具的数据"、788.8 GiB 分区为何 `df` 看不见、
以及 CUDA 为什么只能各自自带。**这些结论都标了是事实还是提案。**
