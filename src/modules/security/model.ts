import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "../../core/config.ts";
import { run, which } from "../../core/exec.ts";
import { agentAvailable, callAgent } from "../../core/privileged.ts";
import { parseAptUpgradable } from "../packages/apt.ts";
import type {
  AcceptedLogin,
  CredentialFact,
  CredentialsFacts,
  FailedUnit,
  LoginFailureIp,
  LoginsFacts,
  PlainEnvUnit,
  RecentChangeFact,
  SensitiveFacts,
  SensitiveFileFact,
  ServicesFacts,
  SshdFacts,
  UpdatesFacts,
} from "./types.ts";

// ---------------------------------------------------------------------------
// 特权只读事实：经助手取（未安装助手时返回 null，由调用方降级）
// ---------------------------------------------------------------------------

async function helperRead(action: string): Promise<string | null> {
  if (!agentAvailable()) return null;
  try {
    const reply = await callAgent({ action });
    if (!reply.ok && !reply.stdout) return null;
    return reply.stdout;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 纯解析函数（导出以便单测；不产生副作用）
// ---------------------------------------------------------------------------

/** 解析 `sshd -T`：每行 `key value`，键小写；重复键值以 `, ` 连接。 */
export function parseSshdEffective(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const space = line.search(/\s/);
    const key = (space < 0 ? line : line.slice(0, space)).toLowerCase();
    const value = space < 0 ? "" : line.slice(space + 1).trim();
    if (!key) continue;
    out[key] = out[key] ? `${out[key]}, ${value}` : value;
  }
  return out;
}

/** 降级：直接解析 /etc/ssh/sshd_config（主文件，不含 sshd_config.d 与默认值）。 */
export function parseSshdConfig(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = /^(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? "").toLowerCase();
    if (key === "match" || key === "include") continue;
    const value = (match[2] ?? "").trim();
    out[key] = out[key] ? `${out[key]}, ${value}` : value;
  }
  return out;
}

/** 解析 SSH 登录日志（journalctl short-iso 行）：失败统计与成功登录。 */
export function parseAuthLog(text: string): {
  failures: { total: number; byIp: LoginFailureIp[]; samples: string[] };
  accepted: AcceptedLogin[];
} {
  let total = 0;
  const byIp = new Map<string, number>();
  const samples: string[] = [];
  const accepted: AcceptedLogin[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const time = /^(\S+)/.exec(line)?.[1] ?? "";
    const failed = /Failed (\S+) for (?:invalid user )?(\S+) from (\S+) port \d+/.exec(line);
    if (failed) {
      total += 1;
      const ip = failed[3] ?? "";
      if (ip) byIp.set(ip, (byIp.get(ip) ?? 0) + 1);
      samples.push(line.slice(0, 300));
      if (samples.length > 5) samples.shift();
      continue;
    }
    const ok = /Accepted (\S+) for (\S+) from (\S+) port \d+/.exec(line);
    if (ok) {
      accepted.push({
        time,
        method: ok[1] ?? "",
        user: ok[2] ?? "",
        ip: ok[3] ?? "",
      });
    }
  }
  const byIpSorted = [...byIp.entries()]
    .map(([ip, count]) => ({ ip, count }))
    .sort((a, b) => b.count - a.count || a.ip.localeCompare(b.ip))
    .slice(0, 10);
  return {
    failures: { total, byIp: byIpSorted, samples },
    accepted: accepted.slice(-20),
  };
}

/** 解析 `systemctl --failed --plain` 的表格输出。 */
export function parseFailedUnits(stdout: string): FailedUnit[] {
  const out: FailedUnit[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.replace(/^[●\s]+/, "").trim();
    if (!line) continue;
    if (/^(UNIT|Legend:|\d+ loaded units)/i.test(line)) continue;
    if (line.includes("To show all installed")) continue;
    const match = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    const unit = match[1] ?? "";
    if (!unit.includes(".")) continue;
    out.push({
      unit,
      load: match[2] ?? "",
      active: match[3] ?? "",
      sub: match[4] ?? "",
      description: match[5] ?? "",
    });
  }
  return out;
}

/** 解析 `find -printf '%p\t<mtime>[\t<mode>]'` 输出。 */
export function parseFindLines(stdout: string): Array<{ path: string; mtime: string; mode: string | null }> {
  const out: Array<{ path: string; mtime: string; mode: string | null }> = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const [path, mtime, mode] = line.split("\t");
    if (!path) continue;
    out.push({ path, mtime: (mtime ?? "").trim(), mode: mode !== undefined ? mode.trim() : null });
  }
  return out;
}

/** 权限是否"收紧"：组与其他用户无任何权限位。 */
export function isTightPermission(mode: number): boolean {
  return (mode & 0o077) === 0;
}

/** 权限位 → 八进制字符串（如 600 / 644 / 700）。 */
export function formatMode(mode: number): string {
  return (mode & 0o777).toString(8).padStart(3, "0");
}

// ---------------------------------------------------------------------------
// 事实采集
// ---------------------------------------------------------------------------

/** sshd 生效配置：优先经助手 `sshd -T`；未装助手时降级解析主配置。 */
export async function sshdFacts(): Promise<SshdFacts> {
  const viaHelper = await helperRead("security.sshdEffective");
  if (viaHelper !== null) {
    return { source: "helper", config: parseSshdEffective(viaHelper), partial: false };
  }
  try {
    const text = readFileSync("/etc/ssh/sshd_config", "utf8");
    return {
      source: "file",
      config: parseSshdConfig(text),
      partial: true,
      note: "特权助手不可用：仅解析 /etc/ssh/sshd_config 主文件，未含 sshd_config.d 与编译默认值",
    };
  } catch {
    return {
      source: "none",
      config: {},
      partial: true,
      note: "特权助手不可用且无法读取 /etc/ssh/sshd_config",
    };
  }
}

function readUidMap(): Map<number, string> {
  const map = new Map<number, string>();
  try {
    for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
      const parts = line.split(":");
      const name = parts[0];
      const uid = Number(parts[2]);
      if (name && Number.isInteger(uid)) map.set(uid, name);
    }
  } catch {
    // 忽略：无 /etc/passwd 时退化为 uid
  }
  return map;
}

interface CredTarget {
  path: string;
  label: string;
  kind: "file" | "dir";
}

function credentialTargets(): CredTarget[] {
  const home = homedir();
  const targets: CredTarget[] = [
    { path: join(home, "Projects/agent/user/providers.json"), label: "agent providers.json", kind: "file" },
    { path: join(home, "Projects/agent/user/remote/host_key"), label: "agent 主机私钥", kind: "file" },
    { path: join(home, "Projects/agent/user/remote/authorized_keys"), label: "已授权设备公钥表", kind: "file" },
    { path: join(home, "Projects/agent/data"), label: "agent 数据目录", kind: "dir" },
    { path: join(home, "Projects/codebuddy-service/data/service-token"), label: "codebuddy-service 令牌", kind: "file" },
    { path: join(home, "Projects/codebuddy-service/data"), label: "codebuddy-service 数据目录", kind: "dir" },
    {
      path: join(home, ".local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info"),
      label: "CodeBuddy CLI 登录态",
      kind: "file",
    },
    { path: join(home, ".ssh"), label: "~/.ssh 目录", kind: "dir" },
    { path: join(home, ".ssh/authorized_keys"), label: "~/.ssh/authorized_keys", kind: "file" },
    { path: join(home, ".ssh/config"), label: "~/.ssh/config", kind: "file" },
  ];
  try {
    for (const name of readdirSync("/etc/nginx/ssl")) {
      if (/\.(key|pem)$/i.test(name)) {
        targets.push({ path: join("/etc/nginx/ssl", name), label: `nginx 密钥 ${name}`, kind: "file" });
      }
    }
  } catch {
    // /etc/nginx/ssl 不存在或不可读：忽略
  }
  return targets;
}

const SECRET_ENV_RE = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|CREDENTIAL)/i;

/** 凭据与密钥文件权限元数据（只给路径、权限、是否存在；不读值）。 */
export function credentialsFacts(): CredentialsFacts {
  const users = readUidMap();
  const items: CredentialFact[] = [];
  const notes: string[] = [];

  for (const target of credentialTargets()) {
    const expectedMode = target.kind === "dir" ? "700" : "600";
    try {
      const stats = statSync(target.path);
      const mode = formatMode(stats.mode);
      const ok = isTightPermission(stats.mode);
      const owner = users.get(stats.uid) ?? String(stats.uid);
      const item: CredentialFact = {
        path: target.path,
        label: target.label,
        kind: target.kind,
        expectedMode,
        exists: true,
        mode,
        owner,
        ok,
      };
      if (!ok) item.note = "权限过宽：组或其他用户可访问";
      items.push(item);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        items.push({
          path: target.path,
          label: target.label,
          kind: target.kind,
          expectedMode,
          exists: false,
          mode: null,
          owner: null,
          ok: null,
          note: "不存在",
        });
      } else {
        items.push({
          path: target.path,
          label: target.label,
          kind: target.kind,
          expectedMode,
          exists: false,
          mode: null,
          owner: null,
          ok: null,
          note: `无法检查：${code ?? (error as Error).message}`,
        });
        notes.push(`无法检查 ${target.path}：${code ?? (error as Error).message}`);
      }
    }
  }

  const unitsWithPlainEnv: PlainEnvUnit[] = [];
  const unitDir = join(homedir(), ".config/systemd/user");
  try {
    for (const name of readdirSync(unitDir).sort()) {
      if (!name.endsWith(".service")) continue;
      const file = join(unitDir, name);
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const keys = new Set<string>();
      for (const line of text.split("\n")) {
        if (!/^\s*Environment\s*=/i.test(line)) continue;
        for (const m of line.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=/g)) {
          const key = m[1] ?? "";
          if (SECRET_ENV_RE.test(key)) keys.add(key);
        }
      }
      if (keys.size > 0) unitsWithPlainEnv.push({ file, keys: [...keys].sort() });
    }
  } catch {
    // 没有用户 unit 目录
  }

  return {
    items,
    issues: items.filter((item) => item.ok === false).length,
    unitsWithPlainEnv,
    notes,
  };
}

/** 登录失败与最近登录摘要。 */
export async function loginsFacts(): Promise<LoginsFacts> {
  const lastResult = await run("last", ["-n", "20", "-w"], { timeoutMs: 10_000 });
  const last = lastResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^(wtmp|reboot)/i.test(line));

  const authOut = await helperRead("security.authLog");
  if (authOut === null) {
    return {
      source: "none",
      failures: { total: 0, byIp: [], samples: [] },
      accepted: [],
      last,
      note: "特权助手不可用：无法读取 SSH 登录日志（journalctl -u ssh）",
    };
  }
  const parsed = parseAuthLog(authOut);
  return { source: "helper", failures: parsed.failures, accepted: parsed.accepted, last };
}

/** 待安装更新（apt）：总数与安全更新数。 */
export async function updatesFacts(): Promise<UpdatesFacts> {
  if (!which("apt") && !existsSync(config.apt)) {
    return { available: false, total: 0, security: 0, updates: [], reason: "当前系统没有 apt" };
  }
  const result = await run(config.apt, ["list", "--upgradable"], { timeoutMs: 60_000 });
  const updates = parseAptUpgradable(result.stdout).map((update) => ({
    name: update.name,
    current: update.current,
    next: update.next,
    security: update.security === true,
  }));
  return {
    available: true,
    total: updates.length,
    security: updates.filter((update) => update.security).length,
    updates,
    source: "apt list --upgradable",
  };
}

/** 失败的 systemd 单元（系统级与用户级）。 */
export async function servicesFacts(): Promise<ServicesFacts> {
  const [system, user] = await Promise.all([
    run(config.systemctl, ["--failed", "--no-pager", "--plain"], { timeoutMs: 15_000 }),
    run(config.systemctl, ["--user", "--failed", "--no-pager", "--plain"], { timeoutMs: 15_000 }),
  ]);
  return {
    systemFailed: parseFailedUnits(system.stdout),
    userFailed: parseFailedUnits(user.stdout),
  };
}

/** 敏感文件名与近 7 天变更（只给元数据）。 */
export async function sensitiveFacts(): Promise<SensitiveFacts> {
  const notes: string[] = [];
  const home = homedir();
  const projects = join(home, "Projects");
  const sensitiveFiles: SensitiveFileFact[] = [];
  const recentChanges: RecentChangeFact[] = [];

  if (existsSync(projects)) {
    const result = await run(
      "find",
      [
        projects,
        "-maxdepth",
        "3",
        "(",
        "-name",
        "CODEBUDDY.local.md",
        "-o",
        "-name",
        ".env",
        "-o",
        "-name",
        "*.env",
        "-o",
        "-name",
        "*.pem",
        "-o",
        "-name",
        "*.key",
        ")",
        "-printf",
        "%p\t%TY-%Tm-%Td %TH:%TM\t%m\n",
      ],
      { timeoutMs: 20_000 },
    );
    for (const row of parseFindLines(result.stdout).slice(0, 200)) {
      sensitiveFiles.push({ path: row.path, mtime: row.mtime, mode: row.mode });
    }
  }

  const areas = ["/etc/nginx", "/etc/ssh", join(home, ".ssh"), join(home, ".config/systemd/user")];
  for (const area of areas) {
    if (!existsSync(area)) continue;
    const result = await run(
      "find",
      [area, "-maxdepth", "3", "-mtime", "-7", "-printf", "%p\t%TY-%Tm-%Td %TH:%TM\n"],
      { timeoutMs: 15_000 },
    );
    for (const row of parseFindLines(result.stdout).slice(0, 100)) {
      recentChanges.push({ path: row.path, mtime: row.mtime, area });
    }
  }
  if (sensitiveFiles.length > 200 || recentChanges.length > 200) {
    notes.push("结果已截断到前 200 条");
  }
  notes.push("只含元数据（路径、时间、权限），未读取文件内容");
  return {
    sensitiveFiles: sensitiveFiles.slice(0, 200),
    recentChanges: recentChanges.slice(0, 200),
    notes,
  };
}
