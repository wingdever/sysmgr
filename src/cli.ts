#!/usr/bin/env node
/**
 * sysmgr-ctl：sysmgr HTTP API 的薄 CLI。
 *
 * 给 codebuddy（server-audit 等）、agent-host 与人工排障使用；所有能力都走
 * 已有的 HTTP 路由，不另设协议、不直连数据库。
 *
 *   SYSMGR_URL=http://127.0.0.1:5180 node src/cli.ts facts security
 *   node src/cli.ts proposals list --status pending
 *   node src/cli.ts proposals submit --action services.stop --args '{"unit":"nginx.service"}' --analysis "..."
 *   node src/cli.ts proposals comment 3 --author desktop-agent --body "..."
 *   node src/cli.ts proposals decide 3 --approval-file approval.json
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = (process.env.SYSMGR_URL ?? "http://127.0.0.1:5180").replace(/\/$/, "");

/** 读 Web 访问令牌（环境变量 SYSMGR_TOKEN 或 `~/.local/share/sysmgr/web-token`）；没有则不带认证头。 */
function authToken(): string {
  if (process.env.SYSMGR_TOKEN) return process.env.SYSMGR_TOKEN.trim();
  const file =
    process.env.SYSMGR_AUTH_TOKEN_FILE ?? join(homedir(), ".local/share/sysmgr/web-token");
  try {
    if (existsSync(file)) return readFileSync(file, "utf8").trim();
  } catch {
    // 忽略
  }
  return "";
}

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string>;
  help: boolean;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] as string;
    if (token === "-h" || token === "--help") {
      help = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          flags[token.slice(2)] = "true";
        } else {
          flags[token.slice(2)] = next;
          i += 1;
        }
      }
      continue;
    }
    positional.push(token);
  }
  return { positional, flags, help };
}

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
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
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = data.code ? ` [${data.code}]` : "";
    throw new Error(`HTTP ${res.status}${code}: ${data.error ?? "请求失败"}`);
  }
  return data;
}

function parseJsonFlag(flags: Record<string, string>, name: string, fallback: unknown): unknown {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`--${name} 不是合法 JSON`);
  }
}

function numberFlag(flags: Record<string, string>, name: string): number | undefined {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new Error(`--${name} 必须是整数`);
  return value;
}

const USAGE = `sysmgr-ctl — sysmgr HTTP API 薄 CLI（SYSMGR_URL=${BASE}）

用法：
  sysmgr-ctl facts [security|network]            安全 / 网络结构化事实（默认 security）
  sysmgr-ctl candidates                          确定性候选（由事实算出的关注项）
  sysmgr-ctl auto --action a --args '{}'         执行低风险自动动作（tier = auto）
  sysmgr-ctl allow list [--kind k]               放行登记（listener / login / admin_source）
  sysmgr-ctl allow add --kind k --target t [--purpose '...']
  sysmgr-ctl allow delete <id>
  sysmgr-ctl capture --iface eth0 --proto tcp --port 443 [--host ip] [--duration 60] [--max-packets n]
                                                 在抓包策略允许范围内直接抓包（auto；超出策略会提示改策略）
  sysmgr-ctl capture-policy show                 查看当前抓包策略
  sysmgr-ctl capture-policy propose --interfaces eth0 --ports 22,443 [--hosts ''] [--max-duration 120] [--max-packets 50000] [--snaplen 0]
                                                 提交修改抓包策略的提议（需设备签名批准）
  sysmgr-ctl captures list                       列出抓包记录与状态
  sysmgr-ctl captures stop <id>                  停止正在进行的抓包
  sysmgr-ctl captures delete <id>                删除抓包文件与元数据
  sysmgr-ctl traffic-history [--interface eth0] [--hours 24] [--max-points 240]
                                                 流量历史与疑似尖峰
  sysmgr-ctl heavy [--mem-mb 100] [--cpu-pct 5]       资源热点：活跃量大/占用多的应用（按单元/进程聚合）
  sysmgr-ctl audit [--note '...']                     把热点应用推给 CodeBuddy 写识别文档与处理建议
  sysmgr-ctl audits                                    资源审计记录列表
  sysmgr-ctl audit-doc <id>                           查看某次审计文档
  sysmgr-ctl memory [--top 15]                        内存检查：meminfo 细分 / PSI / Swap / Top 进程
  sysmgr-ctl memory-history [--hours 24] [--max-points 240]
                                                 内存使用率历史与压力时段
  sysmgr-ctl filewatch roots|status                   文件变更：监控目录 / 最近扫描状态
  sysmgr-ctl filewatch add-root --path <abs> [--note '...'] | remove-root <id>
  sysmgr-ctl filewatch scan                           立即扫描一轮并记录差分
  sysmgr-ctl filewatch changes [--hours 24] [--root <id>] [--limit 200]
                                                 文件变更时间线
  sysmgr-ctl proposals actions                   动作清单与风险分级
  sysmgr-ctl proposals list [--status s] [--limit n]
  sysmgr-ctl proposals get <id>
  sysmgr-ctl proposals submit --action a --args '{"unit":"x.service"}'
        [--facts '<json>'] [--analysis '<text>'] [--rollback '<text>']
        [--source '<text>'] [--supersedes <id>] [--expires-in <sec>]
  sysmgr-ctl proposals comment <id> --body '<text>' [--author <name>]
  sysmgr-ctl proposals decide <id> --approval '<json>' | --approval-file <path>
  sysmgr-ctl proposals revoke <id> --approval '<json>' | --approval-file <path>  缓冲期内撤销批准
  sysmgr-ctl proposals progress <id>             请求执行中提议的进度
  sysmgr-ctl proposals interrupt <id>            暂时打断执行中的提议（可恢复）
  sysmgr-ctl proposals resume <id>               恢复被暂停的提议
  sysmgr-ctl proposals run <id>                  执行已批准提议的动作（agent 执行者使用）
  sysmgr-ctl proposals finish <id> --ok|--fail [--summary '<text>']  回写执行者结果
`;

async function main(): Promise<void> {
  const { positional, flags, help } = parseArgv(process.argv.slice(2));
  if (help || positional.length === 0) {
    process.stdout.write(USAGE);
    return;
  }
  const [group, ...rest] = positional;

  if (group === "facts") {
    const kind = rest[0] ?? "security";
    if (kind === "security") {
      const data = await request("GET", "/api/security/facts");
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (kind === "network") {
      const [listeners, firewall, nginx, allowlist, traffic] = await Promise.all([
        request("GET", "/api/network/listeners"),
        request("GET", "/api/network/firewall"),
        request("GET", "/api/network/nginx"),
        request("GET", "/api/network/allowlist"),
        request("GET", "/api/network/traffic"),
      ]);
      process.stdout.write(`${JSON.stringify({ listeners, firewall, nginx, allowlist, traffic }, null, 2)}\n`);
      return;
    }
    throw new Error(`未知 facts 类型：${kind}（支持 security / network）`);
  }

  if (group === "candidates") {
    const data = await request("GET", "/api/proposals/candidates");
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "auto") {
    const action = flags.action;
    if (!action) throw new Error("缺少 --action");
    const args = parseJsonFlag(flags, "args", {});
    const data = await request("POST", "/api/proposals/auto", { action, args });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "allow") {
    const sub = rest[0];
    if (sub === "list") {
      const params = new URLSearchParams();
      if (flags.kind) params.set("kind", flags.kind);
      const qs = params.toString();
      const data = await request("GET", `/api/network/allowlist${qs ? `?${qs}` : ""}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "add") {
      if (!flags.kind) throw new Error("缺少 --kind");
      if (!flags.target) throw new Error("缺少 --target");
      const data = await request("POST", "/api/network/allowlist", {
        kind: flags.kind,
        target: flags.target,
        purpose: flags.purpose ?? "",
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "delete" || sub === "del") {
      const id = rest[1];
      if (!id) throw new Error("缺少登记 id");
      const data = await request("DELETE", `/api/network/allowlist/${encodeURIComponent(id)}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    throw new Error(`未知 allow 子命令：${sub ?? "(空)"}（支持 list / add / delete）`);
  }

  if (group === "heavy") {
    const params = new URLSearchParams();
    if (flags["mem-mb"]) params.set("memMb", flags["mem-mb"]);
    if (flags["cpu-pct"]) params.set("cpuPct", flags["cpu-pct"]);
    const qs = params.toString();
    const data = await request("GET", `/api/resources/heavy${qs ? `?${qs}` : ""}`);
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "audit") {
    const data = await request("POST", "/api/resources/audits", { note: flags.note ?? "" });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "audits") {
    const data = await request("GET", "/api/resources/audits");
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "audit-doc") {
    const id = rest[0];
    if (!id) throw new Error("缺少审计记录 id");
    const data = (await request("GET", `/api/resources/audits/${encodeURIComponent(id)}`)) as {
      doc?: string | null;
    };
    if (typeof data.doc === "string") process.stdout.write(data.doc);
    else process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "memory") {
    const top = numberFlag(flags, "top");
    const data = await request("GET", `/api/memory/facts${top !== undefined ? `?top=${top}` : ""}`);
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "memory-history") {
    const params = new URLSearchParams();
    if (flags.hours) params.set("hours", flags.hours);
    if (flags["max-points"]) params.set("maxPoints", flags["max-points"]);
    const qs = params.toString();
    const data = await request("GET", `/api/memory/history${qs ? `?${qs}` : ""}`);
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "filewatch") {
    const sub = rest[0];
    if (sub === "roots") {
      const data = await request("GET", "/api/filewatch/roots");
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "add-root") {
      if (!flags.path) throw new Error("缺少 --path");
      const data = await request("POST", "/api/filewatch/roots", {
        path: flags.path,
        note: flags.note ?? "",
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "remove-root") {
      const id = rest[1];
      if (!id) throw new Error("缺少根目录 id");
      const data = await request("DELETE", `/api/filewatch/roots/${encodeURIComponent(id)}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "scan") {
      const data = await request("POST", "/api/filewatch/scan", {});
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "status") {
      const data = await request("GET", "/api/filewatch/status");
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "changes") {
      const params = new URLSearchParams();
      if (flags.hours) params.set("hours", flags.hours);
      if (flags.root) params.set("rootId", flags.root);
      if (flags.limit) params.set("limit", flags.limit);
      const qs = params.toString();
      const data = await request("GET", `/api/filewatch/changes${qs ? `?${qs}` : ""}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    throw new Error(`未知 filewatch 子命令：${sub ?? "(空)"}`);
  }

  if (group === "traffic-history") {
    const params = new URLSearchParams();
    if (flags.interface) params.set("interface", flags.interface);
    if (flags.hours) params.set("hours", flags.hours);
    if (flags["max-points"]) params.set("maxPoints", flags["max-points"]);
    const qs = params.toString();
    const data = await request("GET", `/api/network/traffic/history${qs ? `?${qs}` : ""}`);
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "capture") {
    const iface = flags.iface;
    if (!iface) throw new Error("缺少 --iface");
    const id = `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const args: Record<string, unknown> = {
      id,
      iface,
      proto: flags.proto ?? "tcp",
      durationSec: numberFlag(flags, "duration") ?? 60,
    };
    if (flags.host) args.host = flags.host;
    const port = numberFlag(flags, "port");
    if (port !== undefined) args.port = port;
    const maxPackets = numberFlag(flags, "max-packets");
    if (maxPackets !== undefined) args.maxPackets = maxPackets;
    const data = await request("POST", "/api/proposals/auto", {
      action: "network.startCapture",
      args,
    });
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }

  if (group === "capture-policy") {
    const sub = rest[0];
    if (sub === "show") {
      const data = await request("GET", "/api/network/capture-policy");
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "propose") {
      const args: Record<string, unknown> = {
        interfaces: flags.interfaces ?? "",
        ports: flags.ports ?? "",
        maxDurationSec: numberFlag(flags, "max-duration") ?? 120,
        maxPacketsCap: numberFlag(flags, "max-packets") ?? 50000,
      };
      if (flags.hosts !== undefined) args.hosts = flags.hosts;
      if (flags.snaplen !== undefined) args.snaplen = numberFlag(flags, "snaplen") ?? 0;
      const data = await request("POST", "/api/proposals", {
        action: "network.setCapturePolicy",
        args,
        facts: [],
        analysis: flags.note ?? "修改抓包策略",
        rollback: "重新提交旧策略并批准",
        source: flags.source ?? "cli",
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    throw new Error(`未知 capture-policy 子命令：${sub ?? "(空)"}（支持 show / propose）`);
  }

  if (group === "captures") {
    const sub = rest[0];
    if (sub === "list") {
      const data = await request("GET", "/api/network/captures");
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "stop") {
      const id = rest[1];
      if (!id) throw new Error("缺少抓包 id");
      const data = await request("POST", "/api/proposals/auto", {
        action: "network.stopCapture",
        args: { id },
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "delete") {
      const id = rest[1];
      if (!id) throw new Error("缺少抓包 id");
      const data = await request("DELETE", `/api/network/captures/${encodeURIComponent(id)}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    throw new Error(`未知 captures 子命令：${sub ?? "(空)"}（支持 list / stop / delete）`);
  }

  if (group === "proposals") {
    const sub = rest[0];
    if (sub === "actions") {
      const data = await request("GET", "/api/proposals/actions");
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "list") {
      const params = new URLSearchParams();
      if (flags.status) params.set("status", flags.status);
      if (flags.limit) params.set("limit", flags.limit);
      const qs = params.toString();
      const data = await request("GET", `/api/proposals${qs ? `?${qs}` : ""}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "get") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      const data = await request("GET", `/api/proposals/${encodeURIComponent(id)}`);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "submit") {
      const action = flags.action;
      if (!action) throw new Error("缺少 --action");
      const args = parseJsonFlag(flags, "args", {});
      const data = await request("POST", "/api/proposals", {
        action,
        args,
        facts: parseJsonFlag(flags, "facts", []),
        analysis: flags.analysis ?? "",
        rollback: flags.rollback ?? "",
        source: flags.source ?? "cli",
        supersedes: numberFlag(flags, "supersedes") ?? null,
        expiresInSec: numberFlag(flags, "expires-in"),
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "comment") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      const body = flags.body;
      if (!body) throw new Error("缺少 --body");
      const data = await request("POST", `/api/proposals/${encodeURIComponent(id)}/comments`, {
        author: flags.author ?? process.env.USER ?? "anonymous",
        body,
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "progress" || sub === "interrupt" || sub === "resume") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      const method = sub === "progress" ? "GET" : "POST";
      const data = await request(method, `/api/proposals/${encodeURIComponent(id)}/${sub}`, method === "POST" ? {} : undefined);
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "revoke") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      let approval: unknown;
      if (flags["approval-file"]) {
        const { readFileSync } = await import("node:fs");
        approval = JSON.parse(readFileSync(flags["approval-file"], "utf8"));
      } else if (flags.approval) {
        approval = parseJsonFlag(flags, "approval", null);
      } else {
        throw new Error("缺少 --approval 或 --approval-file");
      }
      const data = await request("POST", `/api/proposals/${encodeURIComponent(id)}/revoke`, { approval });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "run") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      const data = await request("POST", `/api/proposals/${encodeURIComponent(id)}/run`, {});
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "finish") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      const ok = flags.ok !== undefined && flags.fail === undefined;
      const fail = flags.fail !== undefined && flags.ok === undefined;
      if (!ok && !fail) throw new Error("需要 --ok 或 --fail 之一");
      const data = await request("POST", `/api/proposals/${encodeURIComponent(id)}/finish`, {
        ok,
        summary: flags.summary ?? "",
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    if (sub === "decide") {
      const id = rest[1];
      if (!id) throw new Error("缺少提议 id");
      let approval: unknown;
      if (flags["approval-file"]) {
        const { readFileSync } = await import("node:fs");
        try {
          approval = JSON.parse(readFileSync(flags["approval-file"], "utf8"));
        } catch {
          throw new Error("--approval-file 不是合法 JSON 文件");
        }
      } else if (flags.approval) {
        approval = parseJsonFlag(flags, "approval", null);
      } else {
        throw new Error("缺少 --approval 或 --approval-file");
      }
      const data = await request("POST", `/api/proposals/${encodeURIComponent(id)}/decide`, {
        approval,
      });
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return;
    }
    throw new Error(`未知 proposals 子命令：${sub ?? "(空)"}`);
  }

  throw new Error(`未知命令：${group}`);
}

main().catch((error: unknown) => {
  process.stderr.write(`sysmgr-ctl: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
