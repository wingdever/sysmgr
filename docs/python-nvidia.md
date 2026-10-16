# Python 与 NVIDIA 在这台机器上怎么分层（设计文档）

> **性质**：设计/取舍文档，不是操作手册。全篇标 **事实** / **提案**。
> 本文只描述**现状与权衡**，不含任何"已执行"的动作。
> 相关：[storage-audit-2026-10-16.md](storage-audit-2026-10-16.md)（这些 venv 占了多少盘）、
> [dev-status.md](dev-status.md) 决策 22（模型归位 + 环境去重）。
>
> **快照时间**：2026-10-16。版本号与大小**当场就会过期**，看当下请自己跑 §6。

## 0. 一句话

**驱动由 pacman 管，CUDA 运行时由 pip wheel 自带（这台机器没装系统 CUDA toolkit）；**
**于是每个项目一套 venv，torch + nvidia wheel 被复制了 4 份**（≈16 GiB，
2026-10-16 的硬链接去重吃掉了 **4.79 GiB**）。这不是失误，是三条约束挤出来的唯一可行形状 ——
本文把这三条约束摊开。

## 1. 现状（逐层实测，2026-10-16）

| 层 | 由谁提供 | 位置 | 版本（快照） |
|---|---|---|---|
| 内核驱动 | **pacman** | `/usr/lib/modules/…/nvidia*` | `nvidia-open-dkms` **615.78.08-1**（+ `nvidia-utils`、`nvidia-settings`） |
| nouveau 屏蔽 | 手写配置 | `/etc/modprobe.d/blacklist-nouveau.conf` | — |
| GPU | 硬件 | — | RTX 4050 Laptop，**6141 MiB** VRAM |
| CUDA **toolkit** | **没有** | 无 `/opt/cuda`，PATH 无 `nvcc` | — |
| 系统 Python | **pacman** | `/usr/bin/python3` → `python3.14`，站点包在 `/usr/lib/python3.14/site-packages` | **3.14.8**（externally managed，PEP 668） |
| 系统 python 的第三方库 | **pacman** | 同上 | **~70 个 `python-*` 包**：numpy 2.5.4、pandas 2.3.3、pillow 12.3.0、pyqt5 5.15.11、dbus、brltty… |
| 解释器管理器 | **pacman** | `uv` | **0.13.1** |
| uv 自带解释器 | uv | `~/.local/share/uv/python/`（**0.20 GiB**） | cpython 3.11.15、3.13.15 |
| uv 缓存 | uv | `~/.cache/uv` | **只剩 24 M**（被清过） |
| pipx | **pacman** `python-pipx` | `~/.local/share/pipx/venvs/` | `huggingface-hub` |
| pipx 的应用 | pipx | `~/.local/bin/` | `hf`、`hermes`、`agent-browser`、`codebase-memory-mcp`… |

环境变量（**两处必须一致**，见下 §5）：

```
~/.bashrc:46   UV_TORCH_BACKEND="cu132"          # 只影响 uv **新建**的环境
~/.bashrc:71   HF_ENDPOINT=https://hf-mirror.com
~/.bashrc:75   HF_HOME="$HOME/models/huggingface"
~/.bashrc:76   MODELSCOPE_CACHE="$HOME/models/modelscope"
~/.config/environment.d/10-models.conf           # HF_HOME / MODELSCOPE_CACHE 同上
```

### 1.1 带 CUDA 的环境（本机全部）

| 环境 | Python | torch | nvidia wheel 系列 | 大小 |
|---|---|---|---:|---:|
| `~/Projects/asr/.venv` | 3.13 | `2.14.0+cu130` | `cu13`（13.0.x） | 5.5 G |
| `~/Projects/llm/minimind/.venv` | 3.13 | `2.14.0+cu132` | `cu13`（13.2.x） | 5.9 G |
| `~/Software/llm/vllm/vllm_env` | 3.14.8 | `2.13.0+cu130` | `cu13`（13.0.x）+ **nvcc/cutlass/nvvm** | 8.2 G |
| `~/Service/funasr/.venv` | 3.13 | `2.6.0+cu124` | `cu12`（12.4.x） | 5.7 G |

四个 torch 各不相同：`2.14.0+cu130` / `2.14.0+cu132` / `2.13.0+cu130` / `2.6.0+cu124`；
两个 python 次版本（3.13 ×3、3.14 ×1）。

### 1.2 不带 torch 的环境

| 环境 | Python | 内容 | 大小 |
|---|---|---|---:|
| `~/Service/faster-whisper/fwenv` | 3.14.8 | `ctranslate2 4.8.1` + `onnxruntime 1.28.0` + `faster_whisper 1.2.1` | 436 M |
| `~/sherpa_env` | 3.14.6 | `sherpa_onnx 1.13.4+cuda`（自带 CUDA 构建） | 536 M |

> **一个小坑（实测）**：`fwenv/pyvenv.cfg` 写的是 `version = 3.14.6`，但里面的 python 其实是
> **3.14.8** —— venv 的 `pyvenv.cfg` 记的是**创建时**的基础解释器，pacman 升级 `python` 后它**不会更新**。
> 想判断真实版本，别读 `pyvenv.cfg`，**直接跑 `python -V`**。
> （`sherpa_env` 同理：3.14.6 是创建时，不等于现在。）
>
> **待确认（下次实测 `ldd`）**：这两个环境**都没有 `nvidia-*` wheel**，
> 却要在 GPU 上跑。它们的 cuBLAS / cuDNN 是从哪来的？（可能自带在 `ctranslate2.libs/`
> 或 `sherpa_onnx/lib/` 里，也可能 `dlopen` 系统库 —— 后者在本机**不存在**。）
> **这是个真问题，不是修辞**：如果它们依赖系统 CUDA 库，那"不装系统 CUDA"这条就有例外。

## 2. 为什么 CUDA 走 wheel 而不是系统（三条约束）

1. **torch 只认自己的 wheel。** 官方 wheel 把 cublas / cudnn / nccl / cupti… 打进
   `site-packages/nvidia/`，启动时按**那个路径**加载，**不读 `/opt/cuda`**。
   装系统 CUDA 不会让 torch 用上它，只会多一份 5 G 的、与驱动版本耦合的东西。
2. **驱动版本决定 CUDA 上限，而 wheel 自带下限。** 驱动是 `615.78.08`（CUDA 13.x 时代），
   四个环境分别要 12.4 / 13.0 / 13.2 —— **同时满足**它们的唯一办法就是**各自自带**。
   系统级只能装**一个** CUDA 版本。
3. **`nvcc` 只有"现场编译 CUDA 算子"才需要。** 本机 PATH 里没有 `nvcc`，
   说明**没有这个需求**。（vllm 是例外：它自带 `nvidia_cuda_nvcc` wheel 来编译自己的 kernel
   —— 这也正是它 8.2 G 比别的大的原因之一。）

**推论（事实层面）**：在"多项目、多 torch 版本"的机器上，
**"pip wheel 自带 CUDA" 不是将就，是唯一能同时成立的选择。**

## 3. 复制的真实边界：去重天花板由"版本组合"决定

每个带 CUDA 的环境里，`torch` ≈ 1.5 G、`nvidia/` ≈ 2.7 G。四套 ≈ 16 GiB。

硬链接去重**只能合并内容完全相同的文件**。所以能合并多少，完全取决于
**两个环境的 torch + CUDA 组合是否一致**。实测（版本号逐一比对）：

| 对比 | 结果 |
|---|---|
| `asr`(cu130) ↔ `vllm`(cu130) | **大部分文件可合并** —— `cublas 13.1.1.3`、`cuda_cupti 13.0.85`、`cuda_nvrtc 13.0.88`、`cuda_runtime 13.0.96`、`cufft 12.0.0.61`、`curand 10.4.0.35`、`cusolver 12.0.4.66`、`cusparse 12.6.3.3`、`cusparselt_cu13 0.8.1`、`nvjitlink 13.4.92`、`nvshmem_cu13 3.4.5`、`nvtx 13.0.85` **版本号一字不差** |
| 同上，**不一致的** | `cudnn_cu13`：`9.24.0.43` vs `9.20.0.48`；`nccl_cu13`：`2.30.7` vs `2.29.7` |
| `minimind`(cu132) ↔ 其它 | **一个字节都共享不了**（版本号全不同） |
| `funasr`(cu124) ↔ 其它 | **一个字节都共享不了**（连包名都不同：`nvidia_*_cu12`） |

实测结果与此吻合：去重合并了 **55,989 个文件 / 4.79 GiB**，
其中**跨 `~/Projects` ↔ `~/Software` 约 3 GiB** —— **恰好就是 `asr` ↔ `vllm` 那一份**。

**结论（可操作）**：想再省一大块，**唯一**有效的手段是
**让两个环境的 torch+CUDA 组合完全相同**；清理缓存、换工具、压缩都做不到这件事。

## 4. 提案（**待你裁**，本文不执行）

**提案 A · 收敛 torch/CUDA 组合（收益最大，风险也最大）**
把三个 py3.13 环境里**能兼容**的统一到同一 `torch==X+cuYYY`。
若 `asr` 与 `minimind` 能统一到同一组合，**可再多合并 ~2.5 GiB**；
若四个全统一，理论上限从 4.79 GiB 提到 ~10 GiB 量级。
**代价**：`funasr 1.4.1` 是否接受 torch 2.14？`vllm` 是否锁死 2.13？**逐个验证，不能一刀切。**

**提案 B · 维持现状 + 保住"清单纪律"（最低风险）**
不追求省空间，追求**可重建**：每个环境已有 `requirements.lock.txt`
（asr 64 / minimind 143 / vllm 200 / funasr 120 个包，含 `-e` 与 `git+…@commit`）。
`tools/dedupe-hardlink.mjs` 可**重复跑**（干跑应为 0 = 已饱和）。

**提案 C · 明确写下"不装系统 CUDA toolkit"**
理由是 §2 的三条约束。写下来的意义是**避免以后每隔几个月重新讨论一次**。
**例外**：真正需要 `nvcc` 手工编译时再装（并接受它与驱动版本耦合）。

**提案 D · 系统 Python 的边界（纪律，建议直接采纳）**
- 系统 python **只用 pacman 装**（Arch 是 externally managed / PEP 668）；
- 要装任何 pip 包 → `uv venv` 或 `pipx`，**不要** `pip install --user`（会和 pacman 打架）；
- `~70 个 python-*` 包是**系统工具**（dbus / brltty / pyqt5 等）的依赖，**不是**给你做数据科学用的。

**提案 E · 认清 `UV_TORCH_BACKEND=cu132` 的边界**
它只影响 uv **新建**的环境。**已在的四个环境不会被它改动**
（asr 是 cu130、funasr 是 cu124）—— 所以它**不是**统一手段，
想统一只能**重建环境**（这也是提案 A 成本高的原因）。

**提案 F · 6 GiB VRAM 是真正的天花板**
`vllm` 加载 7B 级模型、`funasr`、`asr` **不可能同时**在 6 GiB 上跑。
将来若要把这些做成 sysmgr 的"服务"，**串行**是硬约束，不是设计偏好。

## 5. 明确**不要**做的事

- **不要**`pip install --user` 往系统 python 塞东西（PEP 668，且与 pacman 文件冲突）。
- **不要**把 venv 提成"系统级共享"（torch 的 ABI 绑死 python 次版本与 CUDA 版本；
  一个项目升级会**炸掉**另一个 —— 现在四个环境互不干扰，正是各自的版本不同换来的）。
- **不要**动 `~/.bashrc` 的 `HF_HOME` / `MODELSCOPE_CACHE`：
  它们必须与 `~/.config/environment.d/10-models.conf` **一致**（终端一份、systemd 用户会话一份），
  改一处会让"终端能跑、服务找不到模型"（这是 `~/models/README.md` 记过的坑）。

## 6. 复测（全是只读）

```bash
# 逐层
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv
pacman -Q | grep -E '^(nvidia|python |uv )'          # 驱动 / 系统 python / uv
ls /opt/cuda 2>/dev/null || echo "无系统 CUDA toolkit"

# 各环境（版本 + 有无 torch + 大小）
for v in ~/Projects/asr/.venv ~/Projects/llm/minimind/.venv \
         ~/Software/llm/vllm/vllm_env ~/Service/funasr/.venv; do
  printf '%-42s %s\n' "$v" "$("$v"/bin/python -c \
    'import torch;print(torch.__version__, torch.version.cuda, torch.cuda.is_available())' 2>/dev/null || echo 无torch)"
done

# 去重天花板：比对两个环境的 nvidia wheel 版本号是否逐字相同
for v in <A> <B>; do ls -d "$v"/lib/python*/site-packages/nvidia_*dist-info | xargs -n1 basename; done | sort
```

sysmgr 侧：`GET /api/storage/usage?path=/home/wing/Projects&limit=100` 看这些环境的实际占用。
