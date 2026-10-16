import type { DatabaseSync } from "node:sqlite";
import { listProjects } from "../projects/store.ts";
import type { Project } from "../projects/types.ts";
import { listClaims, findKnownPort } from "./registry.ts";
import { matchProjectByCwd, suggestPurpose } from "./suggest.ts";
import type { KnownPort, PortClaim, PortEntry, RegistryEntry } from "./types.ts";

// ---------------------------------------------------------------------------
// 对账：把"实时监听"与"已登记结论"合并成三态视图
//   matched   已登记且正在监听
//   unclaimed 正在监听但未登记  ← 待探索清单
//   idle      已登记但未监听
// ---------------------------------------------------------------------------

function pickProcess(entry: PortEntry) {
  return entry.processes.find((p) => p.cwd || p.cmdline) ?? entry.processes[0] ?? null;
}

/** 同一端口可能开多个套接字（IPv4/IPv6/多播）；对账表按 (协议, 端口) 归并。 */
export function mergeByPort(entries: readonly PortEntry[]): PortEntry[] {
  const groups = new Map<string, PortEntry[]>();
  for (const entry of entries) {
    const key = `${entry.protocol}:${entry.port}`;
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }

  const merged: PortEntry[] = [];
  for (const list of groups.values()) {
    const first = list[0] as PortEntry;
    const scope = list.some((e) => e.scope === "any")
      ? "any"
      : list.some((e) => e.scope === "other")
        ? "other"
        : "loopback";
    const addresses = [...new Set(list.map((e) => e.address))];
    const seen = new Set<string>();
    const processes = list
      .flatMap((e) => e.processes)
      .filter((p) => {
        const key = `${p.pid}:${p.fd}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    merged.push({
      ...first,
      scope,
      address: addresses.join(", "),
      processes,
    });
  }
  return merged;
}

/** 建立登记索引：精确 (protocol:port) 与协议为 both 的按端口索引。 */
function indexClaims(claims: readonly PortClaim[]) {
  const exact = new Map<string, PortClaim>();
  const both = new Map<number, PortClaim>();
  for (const claim of claims) {
    if (claim.protocol === "both") both.set(claim.port, claim);
    else exact.set(`${claim.protocol}:${claim.port}`, claim);
  }
  return { exact, both };
}

export function buildRegistry(db: DatabaseSync, rawEntries: readonly PortEntry[]): RegistryEntry[] {
  const entries = mergeByPort(rawEntries);
  const claims = listClaims(db);
  const projects = listProjects(db);
  const { exact, both } = indexClaims(claims);
  const used = new Set<number>();
  const result: RegistryEntry[] = [];

  for (const entry of entries) {
    const claim = exact.get(`${entry.protocol}:${entry.port}`) ?? both.get(entry.port) ?? null;
    if (claim) used.add(claim.id);

    let suggestion = null;
    if (!claim) {
      const known: KnownPort | null = findKnownPort(db, entry.protocol, entry.port);
      const proc = pickProcess(entry);
      const project: Project | null = matchProjectByCwd(proc?.cwd, projects);
      suggestion = suggestPurpose({ entry, known, project });
    }

    result.push({
      protocol: entry.protocol,
      port: entry.port,
      address: entry.address,
      scope: entry.scope,
      state: entry.state,
      processes: entry.processes,
      claim,
      suggestion,
      status: claim ? "matched" : "unclaimed",
    });
  }

  // 已登记但未监听
  for (const claim of claims) {
    if (used.has(claim.id)) continue;
    result.push({
      protocol: claim.protocol,
      port: claim.port,
      address: null,
      scope: null,
      state: null,
      processes: [],
      claim,
      suggestion: null,
      status: "idle",
    });
  }

  const rank = { unclaimed: 0, matched: 1, idle: 2 } as const;
  result.sort(
    (a, b) => rank[a.status] - rank[b.status] || a.port - b.port || a.protocol.localeCompare(b.protocol),
  );
  return result;
}

export interface RegistryStats {
  listening: number;
  matched: number;
  unclaimed: number;
  idle: number;
}

export function registryStats(entries: readonly RegistryEntry[]): RegistryStats {
  return {
    listening: entries.filter((e) => e.status !== "idle").length,
    matched: entries.filter((e) => e.status === "matched").length,
    unclaimed: entries.filter((e) => e.status === "unclaimed").length,
    idle: entries.filter((e) => e.status === "idle").length,
  };
}
