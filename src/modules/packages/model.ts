import { config } from "../../core/config.ts";
import { isValidPkgName, run, which, type RunResult } from "../../core/exec.ts";
import { humanBytes } from "../../core/format.ts";
import type {
  InstalledPackage,
  PackageInfo,
  RepoPackage,
  SizeInfo,
  UpdateInfo,
} from "./types.ts";

/** 仅只读查询：这里的所有子命令都不需要 root。 */
function pacman(args: readonly string[], timeoutMs?: number): Promise<RunResult> {
  return run(config.pacman, args, { timeoutMs });
}

// ---------------------------------------------------------------------------
// 纯解析函数（导出以便单测；不产生副作用）
// ---------------------------------------------------------------------------

/** 解析 `pacman -Q` 输出："name version"。 */
export function parseQOutput(stdout: string): InstalledPackage[] {
  const out: InstalledPackage[] = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    const space = text.indexOf(" ");
    if (space < 0) continue;
    out.push({ name: text.slice(0, space), version: text.slice(space + 1).trim() });
  }
  return out;
}

/** 解析 `pacman -Ss` 输出（每个命中占两行：标题行 + 缩进描述行）。 */
export function parseSearchOutput(stdout: string): RepoPackage[] {
  const out: RepoPackage[] = [];
  const lines = stdout.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = /^(\S+)\/(\S+)\s+(\S+)(?:\s+\[installed(?::\s*([^\]]+))?\])?/.exec(line);
    if (!match) continue;
    out.push({
      repo: match[1] ?? "",
      name: match[2] ?? "",
      version: match[3] ?? "",
      installed: match[4] ?? null,
      description: (lines[i + 1] ?? "").trim(),
    });
    i += 1; // 跳过描述行
  }
  return out;
}

/** 解析 `pacman -Qu` / `checkupdates` 输出："name old -> new"。 */
export function parseUpdateLines(stdout: string): UpdateInfo[] {
  const out: UpdateInfo[] = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    const match = /^(\S+)\s+(\S+)\s+->\s+(\S+)$/.exec(text);
    if (!match) continue;
    out.push({ name: match[1] ?? "", current: match[2] ?? "", next: match[3] ?? "" });
  }
  return out;
}

/** 解析 `pacman -Qi`/`-Si` 的 "Key : Value" 块，拼接缩进的续行。 */
export function parseKeyValues(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const raw of stdout.split("\n")) {
    const match = /^([A-Za-z][A-Za-z0-9 ]*)\s*:\s?(.*)$/.exec(raw);
    if (match) {
      current = (match[1] ?? "").trim();
      out[current] = (match[2] ?? "").trim();
    } else if (current && raw.trim()) {
      out[current] = `${out[current] ?? ""} ${raw.trim()}`.trim();
    } else if (!raw.trim()) {
      current = null;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 只读查询
// ---------------------------------------------------------------------------

/** 列出全部已安装包。 */
export async function listInstalled(): Promise<InstalledPackage[]> {
  const result = await pacman(["-Q"], 30_000);
  return parseQOutput(result.stdout);
}

/** 在同步库中搜索。空查询返回空数组（避免拉取全量输出）。 */
export async function search(query: string, limit = 100): Promise<RepoPackage[]> {
  const term = query.trim();
  if (!term) return [];
  const result = await pacman(["-Ss", term], 30_000);
  return parseSearchOutput(result.stdout).slice(0, limit);
}

/** 查询单个包详情。未找到返回 null。 */
export async function info(name: string): Promise<PackageInfo | null> {
  if (!isValidPkgName(name)) return null;
  const [local, sync] = await Promise.all([
    pacman(["-Qi", name], 15_000),
    pacman(["-Si", name], 15_000),
  ]);
  if (!local.ok && !sync.ok) return null;
  return {
    name,
    installed: local.ok ? parseKeyValues(local.stdout) : null,
    repo: sync.ok ? parseKeyValues(sync.stdout) : null,
  };
}

/**
 * 检查可更新项。
 * 优先使用 pacman-contrib 的 `checkupdates`（临时库，不污染主 sync db）；
 * 未安装则退化为 `pacman -Qu`（同样是只读的）。
 */
export async function checkUpdates(): Promise<{ source: string; updates: UpdateInfo[] }> {
  if (which("checkupdates")) {
    const result = await run("checkupdates", [], { timeoutMs: 60_000 });
    return { source: "checkupdates", updates: parseUpdateLines(result.stdout) };
  }
  const result = await pacman(["-Qu"], 60_000);
  return { source: "pacman -Qu", updates: parseUpdateLines(result.stdout) };
}

/** 孤儿包（不再被任何包依赖）。 */
export async function listOrphans(): Promise<string[]> {
  const result = await pacman(["-Qdtq"], 20_000);
  return toLines(result.stdout);
}

/** 外部包（不在官方仓库，通常来自 AUR）。 */
export async function listForeign(): Promise<string[]> {
  const result = await pacman(["-Qmq"], 20_000);
  return toLines(result.stdout);
}

/** pacman 下载缓存体积。 */
export async function cacheSize(): Promise<SizeInfo> {
  const dir = "/var/cache/pacman/pkg";
  const result = await run("du", ["-sb", dir], { timeoutMs: 30_000 });
  const bytes = Number(result.stdout.split(/\s+/)[0] ?? "0");
  const safe = Number.isFinite(bytes) ? bytes : 0;
  return { bytes: safe, human: humanBytes(safe) };
}

function toLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
