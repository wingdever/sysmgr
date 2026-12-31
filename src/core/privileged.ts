import { existsSync } from "node:fs";
import { connect } from "node:net";
import { config } from "./config.ts";

/**
 * 特权助手的**客户端**（core 级）。
 *
 * 架构（见 docs/security.md §3、docs/services.md）：
 *
 * ```
 * [ Web 服务 (用户 wing) ] --unix socket--> [ sysmgr-agent (root) ] --> systemctl 等
 *        src/index.ts          /run/sysmgr/agent.sock       src/helper/agent.ts
 * ```
 *
 * 本文件只负责"把结构化动作请求送到助手、把结果拿回来"，**不做任何白名单判断**
 * —— 白名单由助手侧的 `src/helper/actions.ts` 强制（调用方不可信）。
 */

export interface AgentRequest {
  /** 动作 id，形如 "services.restart"（由各模块声明，见 core/types.ts 的 ActionSpec）。 */
  action: string;
  /** 动作参数（结构化，绝非命令字符串）。 */
  args?: Record<string, unknown>;
  /** 设备批准签名（高风险动作在启用批准校验时必填，见 agent-specs v2 identity/approval.md）。 */
  approval?: unknown;
}

export interface AgentReply {
  ok: boolean;
  /** 退出码；被信号终止等异常时为 1。 */
  code: number;
  stdout: string;
  stderr: string;
  /** 协议层/校验层错误（动作不存在、参数不合法等）。 */
  error?: string;
}

/** 助手 socket 路径。 */
export function agentSocket(): string {
  return config.agentSocket;
}

/**
 * 助手是否"看起来可用"。
 * 只做存在性检查（socket 激活时文件常驻，连接会拉起服务），
 * 真正的可用性以 `callAgent` 是否成功为准。
 */
export function agentAvailable(): boolean {
  return existsSync(config.agentSocket);
}

/** 未安装助手时给用户的提示（含安装命令）。 */
export function agentHint(): string {
  return `未检测到特权助手（${config.agentSocket}）。系统级写操作需要先安装：sudo bash ${config.projectRoot}/deploy/install-agent.sh`;
}

/**
 * 调用助手：一次连接 = 一个请求（换行分隔的 JSON）。
 * 连接失败/超时/协议错都会 reject，调用方据此提示用户。
 */
export function callAgent(request: AgentRequest, timeoutMs = 60_000): Promise<AgentReply> {
  return new Promise<AgentReply>((resolve, reject) => {
    const socket = connect(config.agentSocket);
    let buffer = "";
    let settled = false;

    /** 只 settle 一次，并保证连接被关掉。 */
    const finish = (done: () => void): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      done();
    };

    socket.setTimeout(timeoutMs, () => {
      finish(() => reject(new Error(`特权助手响应超时（${Math.round(timeoutMs / 1000)}s）`)));
    });

    socket.on("error", (error: NodeJS.ErrnoException) => {
      const hint =
        error.code === "ENOENT" || error.code === "ECONNREFUSED" ? ` (${agentHint()})` : "";
      finish(() => reject(new Error(`无法连接特权助手：${error.message}${hint}`)));
    });

    socket.on("connect", () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      let reply: AgentReply;
      try {
        reply = JSON.parse(line) as AgentReply;
      } catch {
        finish(() => reject(new Error("特权助手返回了非法 JSON")));
        return;
      }
      finish(() => resolve(reply));
    });

    socket.on("close", () => {
      finish(() => reject(new Error("特权助手提前关闭了连接")));
    });
  });
}
