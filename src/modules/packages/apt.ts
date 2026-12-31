import { config } from "../../core/config.ts";
import { isValidPkgName, run, which } from "../../core/exec.ts";
import { humanBytes } from "../../core/format.ts";
import type { DepIndex } from "./graph.ts";
import type {
  InstalledPackage,
  PackageInfo,
  RepoPackage,
  SizeInfo,
  UpdateInfo,
} from "./types.ts";

// ---------------------------------------------------------------------------
// 纯解析函数（导出以便单测；不产生副作用）
// ---------------------------------------------------------------------------

/** 解析 `dpkg-query -W -f='${Package}\t${Version}\n'`。 */
export function parseDpkgQuery(stdout: string): InstalledPackage[] {
  const out: InstalledPackage[] = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    const tab = text.indexOf("\t");
    const space = text.indexOf(" ");
    const sep = tab >= 0 ? tab : space;
    if (sep < 0) continue;
    out.push({ name: text.slice(0, sep).trim(), version: text.slice(sep + 1).trim() });
  }
  return out;
}

/** 解析 `apt-cache search --names-only` 的输出行："name - description"。 */
export function parseAptSearch(stdout: string): Array<{ name: string; description: string }> {
  const out: Array<{ name: string; description: string }> = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("WARNING") || text.startsWith("Sorting")) continue;
    const idx = text.indexOf(" - ");
    if (idx <= 0) continue;
    const name = text.slice(0, idx).trim();
    if (!/^[a-z0-9][a-z0-9+.:-]*$/i.test(name)) continue;
    out.push({ name, description: text.slice(idx + 3).trim() });
  }
  return out;
}

export interface AptListEntry {
  name: string;
  /** 首个非 `now` 的套件名；只有 `now` 时为 "now"。 */
  repo: string;
  /** 套件列表（含 security 判定用）。 */
  suites: string[];
  version: string;
  arch: string;
  installed: string | null;
  upgradableFrom: string | null;
  local: boolean;
}

/**
 * 解析 `apt list` 系列输出：
 *   pkg/noble-updates,noble-security,now 1.2 amd64 [installed,automatic]
 *   pkg/noble-updates,noble-security 1.3 amd64 [upgradable from: 1.2]
 *   pkg/now 1.0 amd64 [installed,local]
 */
export function parseAptList(stdout: string): AptListEntry[] {
  const out: AptListEntry[] = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("Listing") || text.startsWith("WARNING")) continue;
    const match = /^(\S+)\/(\S+)\s+(\S+)\s+(\S+)(?:\s+\[([^\]]*)\])?$/.exec(text);
    if (!match) continue;
    const name = match[1] ?? "";
    if (!name) continue;
    const suites = (match[2] ?? "").split(",").filter(Boolean);
    const repo = suites.find((s) => s !== "now") ?? "now";
    const flags = (match[5] ?? "")
      .split(",")
      .map((f) => f.trim())
      .filter(Boolean);
    let installed: string | null = null;
    let upgradableFrom: string | null = null;
    let local = false;
    for (const flag of flags) {
      if (flag === "installed") installed = match[3] ?? null;
      else if (flag === "local") {
        local = true;
        if (installed === null) installed = match[3] ?? null;
      } else if (flag.startsWith("upgradable from:")) {
        upgradableFrom = flag.slice("upgradable from:".length).trim();
      }
    }
    out.push({
      name,
      repo,
      suites,
      version: match[3] ?? "",
      arch: match[4] ?? "",
      installed,
      upgradableFrom,
      local,
    });
  }
  return out;
}

/** 由 `apt list --upgradable` 输出解析可更新项（带安全更新标记）。 */
export function parseAptUpgradable(stdout: string): UpdateInfo[] {
  const out: UpdateInfo[] = [];
  const seen = new Set<string>();
  for (const entry of parseAptList(stdout)) {
    if (!entry.upgradableFrom || seen.has(entry.name)) continue;
    seen.add(entry.name);
    const security = entry.suites.some((s) => /security/i.test(s));
    out.push({
      name: entry.name,
      current: entry.upgradableFrom,
      next: entry.version,
      security,
    });
  }
  return out;
}

/** 解析一个 Debian 控制信息段（`dpkg-query -s` / `apt-cache show`），续行拼接进前一键。 */
export function parseDebianStanza(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const raw of stdout.split("\n")) {
    if (!raw.trim()) {
      if (current !== null) break; // 只取第一段
      continue;
    }
    const match = /^([A-Za-z0-9-]+):\s?(.*)$/.exec(raw);
    if (match) {
      current = match[1] ?? "";
      out[current] = (match[2] ?? "").trim();
    } else if (current && /^\s/.test(raw)) {
      const text = raw.trim();
      out[current] = out[current] ? `${out[current]} ${text}` : text;
    }
  }
  return out;
}

/** 解析 `apt-get -s autoremove` 的 Remv 行。 */
export function parseAutoremove(stdout: string): string[] {
  const names: string[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^(?:Remv|Purg)\s+(\S+)/.exec(line.trim());
    if (!match) continue;
    const name = (match[1] ?? "").split(":")[0] ?? "";
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 依赖 token 的包名基名：去掉版本约束 `(>= 1.0)`、架构限定 `:any` 与替代符号。 */
function cleanDepName(token: string): string {
  const match = /^[^\s:(<=\[]+/.exec(token.trim());
  return match ? match[0] : "";
}

function splitClauses(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 由 `dpkg-query -W -f='${Package}\t${Version}\t${Depends}\t${Provides}\n'`
 * 的输出建立依赖索引（纯函数）。
 *
 * - 依赖用 `,` 分句、`|` 表可选；优先选已安装的那个候选，否则取第一个；
 * - 去掉架构限定（`:any` / `:amd64`）与版本约束（`(>= 1.0)`）；
 * - 虚拟包名经 Provides 映射回真实包；
 * - 归位不了的 token 计入 unresolved。
 */
export function buildAptIndex(stdout: string): DepIndex {
  const version = new Map<string, string>();
  const clausesByName = new Map<string, string[][]>();
  const provides = new Map<string, string>();

  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const [nameRaw, verRaw, dependsRaw, providesRaw] = line.split("\t");
    const name = (nameRaw ?? "").trim();
    if (!name) continue;
    version.set(name, (verRaw ?? "").trim());
    const clauses = splitClauses(dependsRaw ?? "")
      .map((clause) =>
        clause
          .split("|")
          .map((alt) => cleanDepName(alt))
          .filter(Boolean),
      )
      .filter((alts) => alts.length > 0);
    clausesByName.set(name, clauses);
    for (const clause of splitClauses(providesRaw ?? "")) {
      const base = cleanDepName(clause);
      if (!base || base === name) continue;
      const existing = provides.get(base);
      if (existing === undefined || name < existing) provides.set(base, name);
    }
  }

  const deps = new Map<string, string[]>();
  const rdeps = new Map<string, string[]>();
  for (const name of version.keys()) rdeps.set(name, []);
  let unresolved = 0;

  for (const name of version.keys()) {
    const targets = new Set<string>();
    for (const alts of clausesByName.get(name) ?? []) {
      const chosen = alts.find((alt) => version.has(alt) || provides.has(alt)) ?? null;
      if (!chosen) {
        unresolved += 1;
        continue;
      }
      const target = version.has(chosen) ? chosen : provides.get(chosen);
      if (!target || target === name) continue;
      targets.add(target);
    }
    const list = [...targets].sort();
    deps.set(name, list);
    for (const target of list) rdeps.get(target)?.push(name);
  }
  for (const list of rdeps.values()) list.sort();
  return { version, deps, rdeps, unresolved };
}

// ---------------------------------------------------------------------------
// 只读查询（apt 后端）
// ---------------------------------------------------------------------------

/** 列出全部已安装包。 */
export async function listInstalled(): Promise<InstalledPackage[]> {
  const result = await run(config.dpkgQuery, ["-W", "-f=${Package}\t${Version}\n"], {
    timeoutMs: 30_000,
  });
  return parseDpkgQuery(result.stdout);
}

/** 在可安装包中搜索。空查询返回空数组。 */
export async function search(query: string, limit = 100): Promise<RepoPackage[]> {
  const term = query.trim();
  if (!term || term.startsWith("-")) return [];
  const result = await run(config.aptCache, ["search", "--names-only", "--", term], {
    timeoutMs: 30_000,
  });
  const hits = parseAptSearch(result.stdout);
  if (hits.length === 0) return [];
  const names = hits.slice(0, limit).map((hit) => hit.name);
  const list = await run(config.apt, ["list", "-a", ...names], { timeoutMs: 30_000 });
  const byName = new Map<string, AptListEntry>();
  for (const entry of parseAptList(list.stdout)) {
    const existing = byName.get(entry.name);
    // 优先保留带已安装标记的条目，否则保留第一个
    if (!existing || (entry.installed && !existing.installed)) byName.set(entry.name, entry);
  }
  return hits.slice(0, limit).map((hit) => {
    const entry = byName.get(hit.name);
    return {
      repo: entry?.repo ?? "apt",
      name: hit.name,
      version: entry?.version ?? "",
      installed: entry?.installed ?? null,
      description: hit.description,
    };
  });
}

/** 查询单个包详情。未找到返回 null。 */
export async function info(name: string): Promise<PackageInfo | null> {
  if (!isValidPkgName(name)) return null;
  const [local, repo] = await Promise.all([
    run(config.dpkgQuery, ["-s", name], { timeoutMs: 15_000 }),
    run(config.aptCache, ["show", "--no-all-versions", name], { timeoutMs: 15_000 }),
  ]);
  if (!local.ok && !repo.ok) return null;
  return {
    name,
    installed: local.ok ? parseDebianStanza(local.stdout) : null,
    repo: repo.ok ? parseDebianStanza(repo.stdout) : null,
  };
}

/** 检查可更新项（`apt list --upgradable`，只读）。 */
export async function checkUpdates(): Promise<{ source: string; updates: UpdateInfo[] }> {
  const result = await run(config.apt, ["list", "--upgradable"], { timeoutMs: 60_000 });
  return { source: "apt list --upgradable", updates: parseAptUpgradable(result.stdout) };
}

/** 孤儿包：`apt-get -s autoremove` 模拟将移除的包。 */
export async function listOrphans(): Promise<string[]> {
  const result = await run(config.aptGet, ["-s", "autoremove"], { timeoutMs: 60_000 });
  return parseAutoremove(result.stdout);
}

/** 外部包：本地安装（不在任何仓库）的包。 */
export async function listForeign(): Promise<string[]> {
  const result = await run(config.apt, ["list", "--installed"], { timeoutMs: 30_000 });
  return parseAptList(result.stdout)
    .filter((entry) => entry.local)
    .map((entry) => entry.name)
    .sort();
}

/** apt 下载缓存体积（无权限读 partial 子目录时仍取 du 报出的总量）。 */
export async function cacheSize(): Promise<SizeInfo> {
  const result = await run("du", ["-sb", "/var/cache/apt/archives"], { timeoutMs: 30_000 });
  const bytes = Number(result.stdout.split(/\s+/)[0] ?? "0");
  const safe = Number.isFinite(bytes) ? bytes : 0;
  return { bytes: safe, human: humanBytes(safe) };
}

/** 读取全部已安装包的依赖索引（dpkg 数据库一次取全）。 */
export async function loadAptIndex(): Promise<DepIndex> {
  const result = await run(
    config.dpkgQuery,
    ["-W", "-f=${Package}\t${Version}\t${Depends}\t${Provides}\n"],
    { timeoutMs: 30_000 },
  );
  return buildAptIndex(result.stdout);
}

/** 供上层判断是否存在 apt 工具链（测试与降级提示用）。 */
export function hasAptTools(): boolean {
  return which("apt-get") !== null || which("dpkg-query") !== null;
}
