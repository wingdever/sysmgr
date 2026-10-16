import type { Project } from "../projects/types.ts";
import type { KnownPort, PortEntry, Suggestion } from "./types.ts";

// ---------------------------------------------------------------------------
// 推断层：把"实时证据"折算成"候选用途"（纯函数，不落库）
//
// 这是"探索"的核心：机器先猜，人来确认。见 docs/ports.md。
// ---------------------------------------------------------------------------

/** 从条目里挑一个代表性进程（有 cwd/cmdline 的优先）。 */
function pickProcess(entry: PortEntry) {
  return (
    entry.processes.find((p) => p.cwd || p.cmdline) ??
    entry.processes[0] ??
    null
  );
}

/**
 * 用进程工作目录匹配项目：取"最长的、路径边界正确的前缀"。
 * 例：cwd=/home/wing/Projects/blog/src，project.path=/home/wing/Projects/blog → 命中。
 */
export function matchProjectByCwd(cwd: string | undefined, projects: readonly Project[]): Project | null {
  if (!cwd) return null;
  const normalized = cwd.replace(/\/+$/, "");
  let best: Project | null = null;
  for (const project of projects) {
    const base = project.path?.replace(/\/+$/, "");
    if (!base) continue;
    if (normalized === base || normalized.startsWith(`${base}/`)) {
      if (!best || (best.path?.length ?? 0) < base.length) best = project;
    }
  }
  return best;
}

export interface SuggestInput {
  entry: PortEntry;
  known: KnownPort | null;
  project: Project | null;
}

/** 推断候选用途。优先级：项目 > 常见端口 > 进程名。 */
export function suggestPurpose({ entry, known, project }: SuggestInput): Suggestion {
  const proc = pickProcess(entry);
  const processLabel = proc?.cmdline ?? proc?.name ?? "";

  const parts: string[] = [];
  if (known?.description) parts.push(known.description);
  if (proc?.name) parts.push(`进程 ${proc.name}`);
  if (proc?.cmdline) parts.push(proc.cmdline);
  if (proc?.cwd) parts.push(`工作目录 ${proc.cwd}`);

  const base: Omit<Suggestion, "purpose" | "source"> = {
    description: parts.join(" · "),
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    projectPath: project?.path ?? null,
    unit: null,
  };

  if (project) return { ...base, purpose: project.name, source: "project" };
  if (known) return { ...base, purpose: known.name, source: "known-port" };
  if (processLabel) return { ...base, purpose: processLabel, source: "process" };
  return { ...base, purpose: "", source: "none" };
}
