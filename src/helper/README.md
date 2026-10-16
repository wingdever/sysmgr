# 特权执行器（root）

**状态：已实现。** 只覆盖 `services` 模块的 system 范围动词（启停/启用禁用/重置失败）。
`packages.*` 等其余特权动作仍只是**声明**，尚未实现（见 `docs/dev-status.md` 决策 18、19）。

完整说明见 **[../docs/services.md](../docs/services.md)**，设计背景见
[../docs/security.md](../docs/security.md) §3。

## 目录内容

| 文件 | 职责 |
|---|---|
| `actions.ts` | 动作白名单：`{action, args}` → argv；协议解析（纯函数，可单测） |
| `agent.ts` | unix socket 服务：串行化 + 执行 + 结构化回包 + 空闲退出 |

## 运行方式

1. **socket 激活**（生产）：`deploy/sysmgr-agent.socket` 持有
   `/run/sysmgr/agent.sock`，只在有连接时拉起本进程（监听 fd = fd 3）。
   安装：`sudo bash deploy/install-agent.sh`。
2. **独立运行**（开发/测试）：
   `SYSMGR_AGENT_SOCKET=/tmp/opencode/agent.sock node src/helper/agent.ts`
   见 `tests/helper-agent.test.ts`（端到端：真进程 + 真 socket + 白名单边界）。

## 铁律

- **绝不接受命令字符串**，只接受 `{action, args}`，且 action 必须在白名单内；
- 永远 argv 数组 + `shell: false`，不经 shell；
- 参数在此**再校验一次**（调用方不可信）；
- 只做"白名单 → argv → 执行 → 回结果"：**不碰数据库、不含业务逻辑**；
- 提权只发生在这一个进程里，Web 服务**绝不**以 root 运行。
