#!/usr/bin/env node
/**
 * sysmgr MCP 薄壳（stdio，零依赖）：把 sysmgr 的 HTTP API 包成 MCP 工具，
 * 便于 agent 按 MCP 方式挂载（与 rag / kb-tree / skills-hub 同一种消费方式）。
 *
 * 只做协议适配与转发，不另做判断；所有能力仍走 sysmgr HTTP 路由。
 * 运行：node src/mcp.ts   （SYSMGR_URL 默认 http://127.0.0.1:5180）
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const BASE = (process.env.SYSMGR_URL ?? "http://127.0.0.1:5180").replace(/\/$/, "");

function authToken(): string {
  if (process.env.SYSMGR_TOKEN) return process.env.SYSMGR_TOKEN.trim();
  const file = process.env.SYSMGR_AUTH_TOKEN_FILE ?? join(homedir(), ".local/share/sysmgr/web-token");
  try {
    if (existsSync(file)) return readFileSync(file, "utf8").trim();
  } catch {
    // 忽略
  }
  return "";
}

export type HttpCall = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ ok: boolean; status: number; data: unknown }>;

/** 默认实现：真实 HTTP 调用。 */
export async function httpCall(method: string, path: string, body?: unknown) {
  const token = authToken();
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      accept: "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>, call: HttpCall) => Promise<unknown>;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function qs(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

const TOOLS: ToolDef[] = [
  {
    name: "sysmgr_facts",
    description: "读取服务器结构化安全/网络事实（security：sshd、凭据权限、登录、更新、失败单元、敏感变更；network：监听暴露面、防火墙、nginx/TLS、放行登记）",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["security", "network"] } },
    },
    async run(args, call) {
      if (str(args.kind) === "network") {
        const [listeners, firewall, nginx, allowlist, traffic] = await Promise.all([
          call("GET", "/api/network/listeners"),
          call("GET", "/api/network/firewall"),
          call("GET", "/api/network/nginx"),
          call("GET", "/api/network/allowlist"),
          call("GET", "/api/network/traffic"),
        ]);
        return { listeners: listeners.data, firewall: firewall.data, nginx: nginx.data, allowlist: allowlist.data, traffic: traffic.data };
      }
      return (await call("GET", "/api/security/facts")).data;
    },
  },
  {
    name: "sysmgr_candidates",
    description: "读取由事实直接算出的确定性候选（未放行公网监听、凭据权限过宽、明文环境变量 unit、sshd 弱配置、安全更新积压、失败单元）",
    inputSchema: { type: "object", properties: {} },
    async run(_args, call) {
      return (await call("GET", "/api/proposals/candidates")).data;
    },
  },
  {
    name: "sysmgr_actions",
    description: "列出动作清单与风险分级（auto 自动执行 / approval 必须提议并由设备签名批准）",
    inputSchema: { type: "object", properties: {} },
    async run(_args, call) {
      return (await call("GET", "/api/proposals/actions")).data;
    },
  },
  {
    name: "sysmgr_proposals_list",
    description: "列出提议（可按 status 过滤）",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "pending/approved/rejected/executed/failed/expired/superseded" },
        limit: { type: "number" },
      },
    },
    async run(args, call) {
      return (
        await call(
          "GET",
          `/api/proposals${qs({ status: str(args.status), limit: num(args.limit) })}`,
        )
      ).data;
    },
  },
  {
    name: "sysmgr_proposals_get",
    description: "读取单条提议详情（含意见）",
    inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
    async run(args, call) {
      return (await call("GET", `/api/proposals/${num(args.id) ?? 0}`)).data;
    },
  },
  {
    name: "sysmgr_proposals_submit",
    description: "提交一条高风险动作提议（只接受 approval 级动作；参数需命中动作清单）",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string" },
        args: { type: "object" },
        facts: { type: "array" },
        analysis: { type: "string" },
        rollback: { type: "string" },
        source: { type: "string" },
        supersedes: { type: "number" },
        expiresInSec: { type: "number" },
      },
      required: ["action", "args"],
    },
    async run(args, call) {
      return (
        await call("POST", "/api/proposals", {
          action: str(args.action),
          args: typeof args.args === "object" && args.args !== null ? args.args : {},
          facts: Array.isArray(args.facts) ? args.facts : [],
          analysis: str(args.analysis),
          rollback: str(args.rollback),
          source: str(args.source) || "mcp",
          supersedes: num(args.supersedes) ?? null,
          expiresInSec: num(args.expiresInSec),
        })
      ).data;
    },
  },
  {
    name: "sysmgr_proposals_comment",
    description: "给提议追加意见（附件，不改变提议内容与状态）",
    inputSchema: {
      type: "object",
      properties: { id: { type: "number" }, author: { type: "string" }, body: { type: "string" } },
      required: ["id", "body"],
    },
    async run(args, call) {
      return (
        await call("POST", `/api/proposals/${num(args.id) ?? 0}/comments`, {
          author: str(args.author) || "mcp",
          body: str(args.body),
        })
      ).data;
    },
  },
  {
    name: "sysmgr_proposals_decide",
    description: "转交设备签名的批准/拒绝（approval 对象来自手机签名，原样提交；执行点会验签）",
    inputSchema: {
      type: "object",
      properties: { id: { type: "number" }, approval: { type: "object" } },
      required: ["id", "approval"],
    },
    async run(args, call) {
      return (
        await call("POST", `/api/proposals/${num(args.id) ?? 0}/decide`, {
          approval: args.approval,
        })
      ).data;
    },
  },
  {
    name: "sysmgr_auto",
    description: "执行低风险自动动作（仅 tier = auto 的动作；高风险会被拒绝）",
    inputSchema: {
      type: "object",
      properties: { action: { type: "string" }, args: { type: "object" } },
      required: ["action"],
    },
    async run(args, call) {
      return (
        await call("POST", "/api/proposals/auto", {
          action: str(args.action),
          args: typeof args.args === "object" && args.args !== null ? args.args : {},
        })
      ).data;
    },
  },
];

const toolByName = new Map(TOOLS.map((tool) => [tool.name, tool]));

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** 处理一条 JSON-RPC 请求；通知（无 id）返回 null。 */
export async function dispatch(
  message: JsonRpcRequest,
  call: HttpCall = httpCall,
): Promise<Record<string, unknown> | null> {
  const id = message.id ?? null;
  const method = message.method ?? "";
  if (id === null || id === undefined) return null; // notification（如 notifications/initialized）

  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, msg: string) => ({ jsonrpc: "2.0", id, error: { code, message: msg } });

  if (method === "initialize") {
    return reply({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "sysmgr", version: "0.1.0" },
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") {
    return reply({
      tools: TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    });
  }
  if (method === "tools/call") {
    const params = (message.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
    const tool = toolByName.get(params.name ?? "");
    if (!tool) return error(-32602, `未知工具：${params.name ?? ""}`);
    try {
      const result = await tool.run(params.arguments ?? {}, call);
      return reply({
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: false,
      });
    } catch (cause) {
      return reply({
        content: [
          { type: "text", text: `调用失败：${cause instanceof Error ? cause.message : String(cause)}` },
        ],
        isError: true,
      });
    }
  }
  return error(-32601, `不支持的方法：${method}`);
}

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    void (async () => {
      try {
        const message = JSON.parse(text) as JsonRpcRequest;
        const response = await dispatch(message);
        if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
      } catch (cause) {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: `解析失败：${cause instanceof Error ? cause.message : String(cause)}` },
          })}\n`,
        );
      }
    })();
  });
}

// 仅在被直接执行时启动 stdio 循环（被测试 import 时不读 stdin）
if (process.argv[1] && process.argv[1].endsWith("mcp.ts")) {
  void main();
}
