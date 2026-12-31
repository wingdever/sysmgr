import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";

/**
 * 抓包策略（硬护栏）：
 * - 在策略允许的范围内抓包是普通操作（auto）；
 * - 修改策略（扩大可抓的接口/端口/主机/时长/包数/截断长度）是高风险动作，
 *   须经设备签名的提议批准（network.setCapturePolicy）。
 *
 * 策略存为 captureDir/policy.json（由 root 助手在批准后写入，属主可读）；
 * 文件不存在时使用内置默认策略。执行点（助手）与校验层（catalog）读同一份文件。
 */

export interface CapturePolicy {
  /** 允许抓包的接口名列表（不允许 "any"）。 */
  interfaces: string[];
  /** 允许出现在规则里的端口列表；非空时每次抓包必须指定端口且命中其一。 */
  ports: number[];
  /** 允许的主机 IP 列表；非空时每次抓包必须指定主机且命中其一。 */
  allowedHosts: string[];
  /** 单次抓包最长时长（秒）。 */
  maxDurationSec: number;
  /** 单次抓包最多抓包数（未指定 maxPackets 时默认取它）。 */
  maxPacketsCap: number;
  /** 每包截断长度（字节），0 表示完整包。 */
  snaplen: number;
}

export const DEFAULT_CAPTURE_POLICY: CapturePolicy = {
  interfaces: ["eth0"],
  ports: [22, 53, 80, 443, 8443, 8444],
  allowedHosts: [],
  maxDurationSec: 120,
  maxPacketsCap: 50_000,
  snaplen: 0,
};

export const CAPTURE_PROTOCOLS = ["tcp", "udp", "icmp", "any"] as const;
export type CaptureProto = (typeof CAPTURE_PROTOCOLS)[number];

export function policyFilePath(captureDir: string): string {
  return join(captureDir, "policy.json");
}

function parseStringList(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parsePortList(raw: unknown): number[] | null {
  if (typeof raw !== "string") return null;
  const parts = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,5}$/.test(part)) return null;
    const port = Number(part);
    if (port < 1 || port > 65535) return null;
    if (!out.includes(port)) out.push(port);
  }
  return out;
}

/** 把网络/提议参数（逗号分隔字符串与数字）解析为规范化策略；非法返回错误字符串。 */
export function policyFromArgs(args: Record<string, unknown>): CapturePolicy | string {
  const interfaces = parseStringList(args.interfaces);
  if (!interfaces || interfaces.length === 0) return "interfaces 必须是非空的逗号分隔接口列表";
  for (const iface of interfaces) {
    if (!/^[A-Za-z0-9_.:-]{1,32}$/.test(iface) || iface === "any") {
      return `非法接口名：${iface}（不允许 any）`;
    }
  }
  const ports = parsePortList(args.ports ?? "");
  if (!ports) return "ports 必须是逗号分隔的端口列表（可为空串表示不限制端口）";
  const hosts = parseStringList(args.hosts ?? "") ?? null;
  if (!hosts) return "hosts 必须是逗号分隔的 IP 列表（可为空串表示不限制主机）";
  for (const host of hosts) {
    if (isIP(host) === 0) return `非法主机地址：${host}`;
  }
  const maxDurationSec = Number(args.maxDurationSec);
  if (!Number.isInteger(maxDurationSec) || maxDurationSec < 1 || maxDurationSec > 900) {
    return "maxDurationSec 必须是 1..900 的整数";
  }
  const maxPacketsCap = Number(args.maxPacketsCap);
  if (!Number.isInteger(maxPacketsCap) || maxPacketsCap < 1 || maxPacketsCap > 200000) {
    return "maxPacketsCap 必须是 1..200000 的整数";
  }
  const snaplen = Number(args.snaplen ?? 0);
  if (!Number.isInteger(snaplen) || snaplen < 0 || snaplen > 262144) {
    return "snaplen 必须是 0..262144 的整数（0 = 完整包）";
  }
  return { interfaces, ports, allowedHosts: hosts, maxDurationSec, maxPacketsCap, snaplen };
}

/** 从文件读取策略（不存在或损坏时回退默认策略）。 */
export function readCapturePolicy(captureDir: string): CapturePolicy {
  const file = policyFilePath(captureDir);
  if (!existsSync(file)) return DEFAULT_CAPTURE_POLICY;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const parsed = policyFromArgs({
      interfaces: Array.isArray(raw.interfaces) ? raw.interfaces.join(",") : "",
      ports: Array.isArray(raw.ports) ? raw.ports.join(",") : "",
      hosts: Array.isArray(raw.allowedHosts) ? raw.allowedHosts.join(",") : "",
      maxDurationSec: raw.maxDurationSec,
      maxPacketsCap: raw.maxPacketsCap,
      snaplen: raw.snaplen,
    });
    return typeof parsed === "string" ? DEFAULT_CAPTURE_POLICY : parsed;
  } catch {
    return DEFAULT_CAPTURE_POLICY;
  }
}

/** 校验一次抓包请求是否符合策略；通过返回 null，否则返回原因。 */
export function validateCaptureRequest(
  args: {
    iface: string;
    proto: CaptureProto;
    host?: string;
    port?: number;
    durationSec: number;
    maxPackets?: number;
  },
  policy: CapturePolicy,
): string | null {
  if (!policy.interfaces.includes(args.iface)) {
    return `接口 ${args.iface} 不在抓包策略允许列表内（${policy.interfaces.join(", ")}）`;
  }
  if (policy.ports.length > 0) {
    if (args.port === undefined) {
      return `抓包策略要求指定端口（允许：${policy.ports.join(", ")}）`;
    }
    if (!policy.ports.includes(args.port)) {
      return `端口 ${args.port} 不在抓包策略允许列表内（${policy.ports.join(", ")}）`;
    }
  }
  if (policy.allowedHosts.length > 0) {
    if (!args.host) return `抓包策略要求指定主机（允许：${policy.allowedHosts.join(", ")}）`;
    if (!policy.allowedHosts.includes(args.host)) {
      return `主机 ${args.host} 不在抓包策略允许列表内`;
    }
  }
  if (args.durationSec > policy.maxDurationSec) {
    return `时长 ${args.durationSec}s 超过策略上限 ${policy.maxDurationSec}s`;
  }
  if (args.maxPackets !== undefined && args.maxPackets > policy.maxPacketsCap) {
    return `maxPackets ${args.maxPackets} 超过策略上限 ${policy.maxPacketsCap}`;
  }
  if (args.proto === "icmp" && args.port !== undefined) {
    return "icmp 不能指定端口";
  }
  return null;
}

/** 由结构化规则构造 BPF 表达式（单参数传给 tcpdump）。 */
export function buildCaptureFilter(args: {
  proto: CaptureProto;
  host?: string;
  port?: number;
}): string {
  const parts: string[] = [];
  if (args.proto !== "any") parts.push(args.proto);
  if (args.host) parts.push(`host ${args.host}`);
  if (args.port !== undefined && args.proto !== "icmp") parts.push(`port ${args.port}`);
  return parts.length ? parts.join(" and ") : "";
}
