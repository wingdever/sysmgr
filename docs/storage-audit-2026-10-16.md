# 家目录存储勘探（2026-10-16 快照）

> **只读勘探**。一次跑完，全部数字出自**同一次 `du` 调用**（`du -a -x -0 -d1 -B1`，
> 由本仓库的 `storage` 模块执行），因此内部自洽。
> 同刻用 `du -xsh ~` 交叉核对：**286G** vs 模块的 **285.2 GiB** —— 一致。
>
> ⚠️ **这些数字当场就开始过期**。本文的价值在**方法与结论**，不在具体字节。
> 要当下的数字：sysmgr「**磁盘与存储**」页（默认一打开就统计主目录）。
> 复测方法见 §9。

## 0. 一句话结论

家目录 **285.2 GiB**，占根分区已用（376 GiB / 440 GiB，**90%**）的约 **76%**。
排行榜前十里有 **六个是"工具/运行时的数据与缓存目录"**（`~/` 下的点目录），
而不是"你的资料"：

```
.local 37.1G（其中 Steam 34.0G）   .gradle 14.8G   .config 10.6G
.cache 25.6G                        .espressif 8.9G  .android 6.9G
```

**最大的三个"你没在 ~/readme.md 里写过"的发现**：
`~/Software/llm` 之外的 `Steam 34G`、`.gradle 15G`、`.config/QQ 2.6G（聊天记录）`。

## 1. 口径说明（先读这条，否则数字会互相打架）

`du` 有一条容易踩的规则：**硬链接的去重是按"单次调用"算的**。

- 同一次 `du` 里，一个 inode 只算一次（无论在几个目录下出现）；
- 分两次 `du` 跑两个目录，同一个 inode **在两次里各算一次**。

本机**已经**存在跨目录硬链接（2026-10-16 的 venv 原地去重，
`~/Projects/**/.venv` 与 `~/Software/llm/vllm` 之间共享了大量 torch/nvidia 文件）。实测：

```
du -shc -- ~/Projects ~/Software   →  46G + 30G = 75G
du -sh  -- ~/Projects; du -sh -- ~/Software  →  46G + 32G = 78G
                                          差 3 GiB ← 就是跨目录共享的那部分
```

**结论：不要把两个分别测出来的目录大小相加。** 本文所有数字都出自**同一次调用**。
（也正因如此，`~/Projects 46G` 和 `~/Software 32G` 这两个常被引用的数字，
加起来会**多算约 3 GiB**。）

另一条老规矩：**`GiB` ≠ `GB`**。本文一律 `GiB`（1024 进制）。

## 2. 家目录一层排行（前 26，合计 285.2 GiB）

| # | 目录 | 大小 | 占比 | 一句话是什么 |
|---:|---|---:|---:|---|
| 1 | `Projects` | 45.3 G | 15.9% | 项目（含 3 个 venv，24.9G 里 4.8G 已去重） |
| 2 | `.local` | 37.1 G | 13.0% | **其中 `share/Steam` 34.0G = 游戏本体 + Proton 运行时** |
| 3 | `Software` | 27.9 G | 9.8% | 未托管软件（面向人） |
| 4 | `.cache` | 25.6 G | 9.0% | 各种缓存 |
| 5 | `Downloads` | 24.6 G | 8.6% | 下载区（77 项，多为游戏安装包/归档） |
| 6 | `KnowledgeBase` | 15.6 G | 5.5% | 无定义（见 §6） |
| 7 | `.gradle` | 14.8 G | 5.2% | 其中 `caches` 10.0G + `wrapper` 4.5G |
| 8 | `.config` | 10.6 G | 3.7% | **其中 `Code` 3.2G、`QQ` 2.6G（聊天记录）** |
| 9 | `Android` | 10.0 G | 3.5% | Android SDK/NDK |
| 10 | `models` | 9.1 G | 3.2% | 模型/数据（已归位） |
| 11 | `.espressif` | 8.9 G | 3.1% | 其中 `tools` 7.0G（ESP-IDF 工具链） |
| 12 | `.android` | 6.9 G | 2.4% | **其中 `avd` 6.9G = 模拟器磁盘镜像** |
| 13 | `Service` | 6.0 G | 2.1% | 未托管软件（面向软件） |
| 14 | `.marscode` | 4.7 G | 1.6% | MarsCode IDE 数据 |
| 15 | `.wine` | 3.6 G | 1.3% | Windows 前缀（`drive_c`） |
| 16 | `.hermes` | 3.5 G | 1.2% | 某工具运行时（`audio_cache`/`bootstrap-cache`） |
| 17 | `Embeds` | 3.2 G | 1.1% | 无定义（见 §6） |
| 18 | `Codes` | 2.9 G | 1.0% | 无定义（见 §6） |
| 19 | `flutter-sdk` | 2.5 G | 0.9% | Flutter SDK |
| 20 | `.vscode` | 2.1 G | 0.7% | 扩展 |
| 21 | `.pub-cache` | 1.9 G | 0.7% | Dart/Flutter 包缓存 |
| 22 | `.qoder-cn` | 1.8 G | 0.6% | Qoder 数据（含 `.models`） |
| 23 | `.stm32cubemx` | 1.6 G | 0.6% | STM32CubeMX 数据 |
| 24 | `vcpkg` | 1.6 G | 0.6% | C++ 包管理器（**位置被 `~/.bashrc` 写死，不可搬**） |
| 25 | `.rustup` | 1.6 G | 0.5% | Rust 工具链 |
| 26 | `STM32CubeMX` | 1.5 G | 0.5% | STM32CubeMX 本体 |

> 剩下的 93 项都 <1.5 GiB。注意 `~/.local/share/Steam` **不在** §0 的"缓存"里 ——
> 它是**已安装的游戏 + Proton 兼容层运行时**，见 §3.2。

## 3. 逐项判真源（只给证据，"删不删"是 §7 的事）

### 3.1 可以重建的（缓存 / 工具链 / 索引）

| 路径 | 大小 | 里面是什么（实测） | 可重建性 |
|---|---:|---|---|
| `.cache/vscode-cpptools/ipch` | 2.9 G | C/C++ IntelliSense 的预编译头 | VSCode 打开项目时重算 |
| `.cache/yay/`（40 个子目录） | 3.3 G | **AUR 的 `makepkg` 现场**（android-platform、android-sdk…） | `makepkg` 重新拉源码 |
| `.cache/tracker3/files` | 2.0 G | tracker 的文件索引 | 重新索引 |
| `.cache/{chromium,yandex-browser,xwechat_files,flutter_local,com.example.asr_app,mozilla}` | 各 1.1–1.6 G | 浏览器/微信/Flutter/某 App 的缓存 | 各处自动重建 |
| `.gradle/caches` | 10.0 G | 按 Gradle 版本分的依赖缓存（7.5 / 8.9 / 9.6.0…） | 构建时重新下载 |
| `.gradle/wrapper` | 4.5 G | 各版本 Gradle 发行包 | `gradlew` 重新下载 |
| `.espressif/tools` + `dist` | 8.1 G | ESP-IDF 的工具链与发行包 | `idf_tools.py install` 重下 |
| `.pub-cache` | 1.9 G | Dart/Flutter 包 | `pub get` |
| `.rustup` | 1.6 G | Rust 工具链 | `rustup` 重装 |
| `.config/Code/CachedExtensionVSIXs` | 0.7 G | **下载的扩展安装包**（装完就没用了） | 重下 |
| `.vscode` / `.qoder-cn` / `.trae` / `.marscode` | 各 1.5–4.7 G | 各 IDE 的扩展/数据 | 部分可重建 |

### 3.2 **不是缓存**的（删了会真的丢东西）

| 路径 | 大小 | 为什么不能当缓存 |
|---|---:|---|
| `.local/share/Steam` | 34.0 G | `steamapps/common` 里是**游戏本体**（Terraria、Magicraft、Super Auto Pets、Norland、Dome Keeper Demo、龙胤立志传 Playtest…）+ **Proton 运行时**（`SteamLinuxRuntime_*`）。**存档在 `steamapps/compatdata`** —— 删了游戏进度就没了 |
| `.config/QQ` | 2.6 G | `arks` / `blob_storage` / `Cache` —— **聊天记录与文件**，属于你的数据 |
| `.config/Code/User` | 1.0 G | 设置 + `workspaceStorage` + `History`（本地历史 = 误删的唯一后悔药） |
| `.android/avd` | 6.9 G | 模拟器的**系统镜像与用户数据**。技术上可重建，但要重装系统镜像，很慢 |
| `.wine/drive_c` | 3.6 G | Windows 前缀里装着的程序与它的数据 |
| `.config/{LarkShell,mozilla,discord,yandex-browser,chromium,WorkBuddy}` | 0.3–1.0 G | 各应用的**登录态/配置/本地数据** |

### 3.3 一个重复模式（实测，不是猜）

**同一个 App 的数据散在三处**，这是 XDG 目录的正常形状，但也意味着
"按大小清理"时**任何单独一处都不能代表它的总量**：

```
com.example.asr_app:  .cache/com.example.asr_app       1.28 G
                      .local/share/com.example.asr_app 0.25 G
                      .config/...                      —
```

同类：`.marscode` / `.workbuddy` 在 `~`、`~/Codes`、`~/Workspace` 下**各有一份**。

## 4. `~/Downloads`：77 项 / 24.6 GiB

前几名（实测）：

| 项 | 大小 | 形态 |
|---|---:|---|
| `Seer/` | 9.8 G | 目录 |
| `Games/` | 2.1 G | 目录 |
| `PC端安装包（更新）.zip` | 2.0 G | 归档 |
| `kpxxz_186137.zip` | 1.4 G | 归档 |
| `Kingdom Rush Genesis v1.00.072a.rar` | 1.2 G | 归档 |
| `lds_1.0.7z` | 1.2 G | 归档 |
| `Dwarves.Glory...zip` + 同名目录 | 0.26 G + 0.6 G | **归档与解压目录并存** |
| `xps_103719.zip` | 0.7 G | 归档 |
| `TRAE-linux-x64.tar.gz` + `TRAE_CN-linux-x64.deb` | 0.6 G + 0.5 G | 安装包 |
| `code-stable-x64-{1789458585,1790759436}.tar.gz` | 0.33 G × 2 | **两个 VSCode 安装包**（而 `~/Software/VSCode-linux-x64` 已是解压好的成品） |
| `立创实战派ESP32-S3-例程-IDF5.4.zip` | 0.3 G | 例程 |
| `.../2026-09-23 17-51-38.mp4` | 0.2 G | 一段录屏 |
| `*AppImage` ×2 | 0.12 G + 0.20 G | 绿色包 |

**观察（证据层面）**：`~/Downloads` 里同时存在 **归档 + 解压后的目录**（`Dwarves.Glory`）、
**安装包 + 已安装的成品**（两个 VSCode tar.gz ↔ `~/Software/VSCode-linux-x64`；
TRAE 的 tar.gz/deb ↔ `~/.trae` 1.5G）。这两类都符合"**已经被消费过**"的特征。

**但哪些是"纯残留"、哪些是"还想留着的收藏"—— 只有你知道**（见 §7 提案 A）。

## 5. 三个未挂载的 ext4 分区（788.8 GiB 空着）

```
nvme0n1p2   282.6 GiB  ext4  未挂载
nvme0n1p3   297.5 GiB  ext4  未挂载
nvme0n1p4   208.7 GiB  ext4  未挂载
```

- `/etc/fstab` 只挂 `/` 与 `/boot/EFI`；`lsblk` 显示这三个 **`mountpoints` 为空**；
- **内容未知** —— 读它们需要 root（本机**没有**免密 sudo）。
- 同盘上还有 `nvme0n1p5` 29.8 GiB **swap**（在用）。
- 另一块盘 `nvme1n1`（953.9 GiB）是 **Windows**（6 个 ntfs/vfat 分区），
  它们也"未挂载"，但那是双系统的另一套，**不是可用空闲空间**。

**待你执行**（我不碰 sudo）：

```bash
for p in 2 3 4; do
  sudo mkdir -p /mnt/probe$p && sudo mount -o ro /dev/nvme0n1$p /mnt/probe$p \
    && echo "== p$p: $(ls -A /mnt/probe$p | head -5 | tr '\n' ' ')" \
    ; sudo umount /mnt/probe$p
done
```

⚠️ **只读挂载（`-o ro`）**，看完就卸。**在确认里面是什么之前，不要格式化、不要写任何东西** ——
788 GiB 里可能就是以前的数据备份。

## 6. 三个"没有定义"的目录（`KnowledgeBase` / `Embeds` / `Codes`）

`~/readme.md` 的现状地图给了它们大小，但**没有给它们一个"格"**。
实测里面是什么（各取前几名）：

| 目录 | 大小 | 里面是什么（实测） |
|---|---:|---|
| `KnowledgeBase` | 15.6 G | `cooperative_research` 11.0G · `Stm32F103` 4.7G · `econemy` 0.2G · `intellegence` · `NewLeft` —— **看起来是资料/研究材料** |
| `Embeds` | 3.2 G | `xiaozhi-esp32` 1.4G **+ 同名的 `xiaozhi-esp32.tar` 0.88G** · `STM32F103ZET6_精英开发板` 1.0G —— 嵌入式素材 |
| `Codes` | 2.9 G | `CipherTalk-Linux` 2.7G · `Python_Onnx` 0.19G · `sherpa-onnx` 0.10G · `stm32f103ze` · `chrome-ext-ima` **+ 同名 `.zip`** · 一个 `.tar.bz2` —— **混着源码项目、素材和归档** |
| `Workspace` | 0.8 G | `coopnet` 0.6G · `netseeker` 0.2G · `skills-main` · `爬虫采集分析技能包_for_Agent` |

**能确定的事实**：

1. `Embeds/xiaozhi-esp32.tar`（0.88G）与同目录已解压的 `xiaozhi-esp32`（1.4G）**并存**；
   `Codes/chrome-ext-ima.zip` 与 `chrome-ext-ima/` 同样并存。→ **归档是冗余副本**（能重打包）。
2. `KnowledgeBase/Stm32F103`（4.7G）、`Embeds/STM32F103ZET6_精英开发板`（1.0G）、
   `~/Projects/ESP32` —— **同一主题散在三处**。
3. `~/Codes` 和 `~/Workspace` 里都有 `.marscode` / `.workbuddy` 子目录，
   与 `~/.marscode` / `~/.workbuddy` 重复。

**要不要给它们定义 → 见 §7 提案 C。**

## 7. 提案（等你在这些上做决定）

> 全部标 **提案**，不是结论。sysmgr 不替你删任何东西。

**提案 A · `~/Downloads` 的"已被消费"归档**
证据：归档与解压目录并存、安装包与成品并存（§4）。
可选动作：把"归档本身已无价值"的那批（两个 VSCode tar.gz、TRAE 的 tar.gz/deb、
`Dwarves.Glory...zip`）列个清单由你逐个确认。**约 2.7 GiB**。

**提案 B · 三个未挂载分区**
先按 §5 只读挂载探明内容，再决定：留作数据盘 / 并入 `/` / 先不动。

**提案 C · 给 `KnowledgeBase` / `Embeds` / `Codes` / `Workspace` 补定义**
摆在面前的有三条路（**要你选**）：
1. 新增第 7 格「**资料**」（不是软件、不是项目、不是数据——是给人读/看的材料）；
2. 按现有判据拆散：源码 → `~/Projects`、素材/固件 → `~/models` 或 `~/Software`、归档 → 清；
3. **明说"就是杂物间"**，写进 `~/readme.md`，不再纠结（也是一种定义，而且成本最低）。

**提案 D · 冗余归档**
`Embeds/xiaozhi-esp32.tar`（0.88G）、`Codes/chrome-ext-ima.zip`、
`Codes/sherpa-onnx-kws-...tar.bz2`（32M）—— 都是"解压/解包后还留着"的副本。

**提案 E · `~/.cache/yay` 3.3 GiB**
里面是 40 个 AUR 的 `makepkg` 现场。它与"`~/build` 放 AUR 构建现场"那条规则**冲突**：
按 `~/build/README.md` 的判据，这些**属于 `~/build` 该管的东西，却躺在 `.cache` 里**。
（`yay` 的缓存目录可配；要不要动是另一件事。）

## 8. 明确**不建议**动的东西

- `~/.local/share/Steam`（游戏本体 + 存档）、`.config/QQ`（聊天记录）、
  `.config/Code/User`（含本地历史）；
- `~/.config/environment.d/`、`~/.bashrc` 里的环境变量（`HF_HOME` 等指到 `~/models`）；
- `~/vcpkg`（`~/.bashrc:69` 写死了 `VCPKG_ROOT`）。

## 9. 怎么复测

一次调用、一层、不跨文件系统：

```bash
# 家目录一层排行（约 7–30 秒）
du -a -x -0 --max-depth=1 -B1 ~ | tr '\0' '\n' | sort -rn | head -30
```

或者直接用 sysmgr（同一套参数，且能点进去看下一层）：

```
GET /api/storage/usage?path=/home/wing&limit=100
```

> 复测时**别忘了 §1**：不同次调用的数字不能相加。
