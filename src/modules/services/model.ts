import { config } from "../../core/config.ts";
import { isValidUnitName, run, type RunResult } from "../../core/exec.ts";
import type {
  BlameEntry,
  BootPhase,
  BootTiming,
  LogResult,
  ServiceScope,
  ServiceUnit,
  TimerEntry,
  TimerRow,
  UnitCounts,
  UnitDetail,
  UnitFileRow,
  UnitRow,
} from "./types.ts";

/**
 * services 模块的**证据层**：把 systemctl / journalctl / systemd-analyze 的
 * 真实输出解析成结构化数据。全部实时查询，**不落库、无表**。
 *
 * 解析优先用 `--output=json`（systemd ≥ 250），避免脆弱的文本解析；
 * 用户的 SQLite 里只会有"这个单元是干什么的"这类推不出来的知识（尚未实现）。
 *
 * 纯函数（parseShow / classifyUnit / countUnits / parseAnalyze / parseBlame /
 * toMilliseconds …）单独导出，便于 tests/services.test.ts 直接单测。
 */

/** systemctl 的通用调用：`systemctl <全局选项> <命令> <命令选项>`。 */
async function systemctl(scope: ServiceScope, args: readonly string[], timeoutMs = 15_000): Promise<RunResult> {
  const prefix = scope === "user" ? ["--user"] : [];
  return run(config.systemctl, [...prefix, ...args], { timeoutMs });
}

/**
 * 带 `--output=json` 的调用。
 * 注意 `--no-pager`/`--output` 是全局选项（须在命令前），而 `--all` 等是命令选项。
 */
async function jsonCall<T>(
  scope: ServiceScope,
  command: string,
  commandArgs: readonly string[] = [],
  timeoutMs = 15_000,
): Promise<T> {
  const res = await systemctl(scope, ["--no-pager", "--output=json", command, ...commandArgs], timeoutMs);
  const text = res.stdout.trim();
  if (!text) {
    throw new Error(res.stderr.trim() || `systemctl ${command} 没有输出（code ${res.code}）`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`systemctl ${command} 的输出不是合法 JSON（需要 systemd ≥ 250）`);
  }
}

// ---------------------------------------------------------------------------
// 纯解析
// ---------------------------------------------------------------------------

/** 单元类型后缀；无点号时回退为空串。 */
export function unitType(unit: string): string {
  const dot = unit.lastIndexOf(".");
  return dot <= 0 ? "" : unit.slice(dot + 1);
}

/** `systemctl show` 的 `Key=Value` 文本 → 属性表（同名多值保留为数组）。 */
export function parseShow(text: string): Record<string, string[]> {
  const props: Record<string, string[]> = {};
  for (const line of text.split("\n")) {
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    (props[key] ??= []).push(value);
  }
  return props;
}

/** 微秒 → 毫秒；非正数（未计划）→ null。 */
export function toMilliseconds(microseconds: unknown): number | null {
  const value = typeof microseconds === "number" ? microseconds : Number(microseconds);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value / 1000);
}

/** 把一行单元记录归类。 */
export function classifyUnit(row: UnitRow, fileState: string | null, scope: ServiceScope): ServiceUnit {
  const transient = fileState === null || fileState === "transient";
  return {
    unit: row.unit,
    scope,
    type: unitType(row.unit),
    load: row.load,
    active: row.active,
    sub: row.sub,
    description: row.description,
    fileState,
    transient,
    failed: row.active === "failed" || row.sub === "failed",
    on: row.active === "active",
  };
}

export function countUnits(units: readonly ServiceUnit[]): UnitCounts {
  return {
    total: units.length,
    failed: units.filter((u) => u.failed).length,
    on: units.filter((u) => u.on).length,
    inactive: units.filter((u) => u.active === "inactive").length,
    enabled: units.filter((u) => u.fileState === "enabled").length,
    transient: units.filter((u) => u.transient).length,
    services: units.filter((u) => u.type === "service").length,
    timers: units.filter((u) => u.type === "timer").length,
  };
}

/** 排序：失败在前 → 活跃在前 → 名称。 */
export function sortUnits(units: readonly ServiceUnit[]): ServiceUnit[] {
  return [...units].sort(
    (a, b) =>
      Number(b.failed) - Number(a.failed) ||
      Number(b.on) - Number(a.on) ||
      a.unit.localeCompare(b.unit),
  );
}

const TIME_UNIT_MS: Record<string, number> = { us: 0.001, ms: 1, s: 1000, min: 60_000 };

/** 解析 `systemd-analyze` 的汇总输出。 */
export function parseAnalyze(text: string): {
  phases: BootPhase[];
  totalMs: number | null;
  targetMs: number | null;
  summary: string;
} {
  const phases: BootPhase[] = [];
  const phaseRe = /([\d.]+)(us|ms|min|s)\s*\((\w+)\)/g;
  for (const match of text.matchAll(phaseRe)) {
    const value = Number(match[1]);
    const factor = TIME_UNIT_MS[match[2] as string] ?? 1;
    phases.push({ name: match[3] as string, ms: Math.round(value * factor) });
  }

  const totalMatch = /=\s*([\d.]+)(us|ms|min|s)/.exec(text);
  const totalMs = totalMatch
    ? Math.round(Number(totalMatch[1]) * (TIME_UNIT_MS[totalMatch[2] as string] ?? 1))
    : null;

  const targetMatch = /(\S+)\s+reached after\s+([\d.]+)(us|ms|min|s)/.exec(text);
  const targetMs = targetMatch
    ? Math.round(Number(targetMatch[2]) * (TIME_UNIT_MS[targetMatch[3] as string] ?? 1))
    : null;

  const summary = text.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
  return { phases, totalMs, targetMs, summary };
}

/** 解析 `systemd-analyze blame`（每行：`<时间> <单元>`）。 */
export function parseBlame(text: string): BlameEntry[] {
  const entries: BlameEntry[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*([\d.]+)(us|ms|min|s)\s+(\S+)\s*$/.exec(line);
    if (!match) continue;
    const value = Number(match[1]);
    const factor = TIME_UNIT_MS[match[2] as string] ?? 1;
    entries.push({ unit: match[3] as string, ms: Math.round(value * factor) });
  }
  return entries.sort((a, b) => b.ms - a.ms);
}

/** 单元详情里"值得一眼看到"的属性（其余可在原始属性里翻）。 */
const KEY_PROPS: readonly string[] = [
  "Id",
  "Description",
  "LoadState",
  "ActiveState",
  "SubState",
  "UnitFileState",
  "UnitFilePreset",
  "Transient",
  "Result",
  "FragmentPath",
  "SourcePath",
  "DropInPaths",
  "MainPID",
  "ControlPID",
  "NRestarts",
  "ExecMainStatus",
  "ExecMainCode",
  "ExecMainStartTimestamp",
  "ExecMainExitTimestamp",
  "MemoryCurrent",
  "TasksCurrent",
  "CPUUsageNSec",
  "Restart",
  "User",
  "Group",
  "WorkingDirectory",
  "Slice",
  "ExecStart",
  "ExecReload",
  "ExecStop",
  "Requires",
  "Wants",
  "After",
  "Before",
  "Conflicts",
  "TriggeredBy",
  "WantedBy",
  "RequiredBy",
  "Documentation",
];

/** 从原始属性里挑出关键属性（每项取首个值）。 */
export function pickKeyProps(props: Record<string, string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of KEY_PROPS) {
    const values = props[name];
    if (!values || values.length === 0) continue;
    out[name] = values[0] as string;
  }
  return out;
}

/** 属性值过长时截断（个别单元的环境变量可达数百 KB）。 */
const MAX_PROP_VALUE = 4_000;
const MAX_PROPS = 400;

function clampProps(props: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, values] of Object.entries(props).slice(0, MAX_PROPS)) {
    out[key] = values.map((v) => (v.length > MAX_PROP_VALUE ? `${v.slice(0, MAX_PROP_VALUE)}…` : v));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------

export interface UnitList {
  scope: ServiceScope;
  counts: UnitCounts;
  units: ServiceUnit[];
}

async function collectUnits(scope: ServiceScope): Promise<UnitList> {
  const [rows, files] = await Promise.all([
    jsonCall<UnitRow[]>(scope, "list-units", ["--all"]),
    jsonCall<UnitFileRow[]>(scope, "list-unit-files").catch(() => [] as UnitFileRow[]),
  ]);
  const stateByUnit = new Map(files.map((file): [string, string] => [file.unit_file, file.state]));
  const units = rows.map((row) => classifyUnit(row, stateByUnit.get(row.unit) ?? null, scope));
  return { scope, counts: countUnits(units), units: sortUnits(units) };
}

/** 一个范围的单元清单。 */
export async function listUnits(scope: ServiceScope): Promise<UnitList> {
  return collectUnits(scope);
}

export interface AllUnits {
  scope: "all";
  counts: UnitCounts;
  perScope: Partial<Record<ServiceScope, UnitCounts>>;
  units: ServiceUnit[];
}

/** 系统 + 用户两个范围（并发查询）。 */
export async function listAllUnits(): Promise<AllUnits> {
  const [system, user] = await Promise.all([collectUnits("system"), collectUnits("user")]);
  const units = [...system.units, ...user.units];
  return {
    scope: "all",
    counts: countUnits(units),
    perScope: { system: system.counts, user: user.counts },
    units: sortUnits(units),
  };
}

/** 单元详情（`systemctl show`）。单元名不合法时抛错。 */
export async function unitDetail(scope: ServiceScope, unit: string): Promise<UnitDetail> {
  if (!isValidUnitName(unit)) throw new Error(`非法单元名：${unit}`);
  const res = await systemctl(scope, ["--no-pager", "show", unit], 10_000);
  if (!res.ok && !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || `systemctl show 失败（code ${res.code}）`);
  }
  const props = clampProps(parseShow(res.stdout));
  return { unit, scope, props, key: pickKeyProps(props) };
}

/** 定时器清单。 */
export async function listTimers(scope: ServiceScope): Promise<TimerEntry[]> {
  const rows = await jsonCall<TimerRow[]>(scope, "list-timers", ["--all"]);
  return rows
    .map((row) => ({
      unit: row.unit,
      scope,
      activates: row.activates ?? null,
      // 只取**绝对时间**。注意 `--output=json` 的 `left`/`passed` 并不可靠
      // （实测 `left` 与 `next` 是同一个绝对时间戳，并非倒计时），
      // 因此"还剩多久""过了多久"一律由前端用 nextMs/lastMs 现算。
      nextMs: toMilliseconds(row.next),
      lastMs: toMilliseconds(row.last),
    }))
    .sort((a, b) => (a.nextMs ?? Number.MAX_SAFE_INTEGER) - (b.nextMs ?? Number.MAX_SAFE_INTEGER));
}

/** 启动耗时（systemd-analyze + blame）。 */
export async function bootTiming(blameLimit = 40): Promise<BootTiming> {
  const [summary, blameRes] = await Promise.all([
    run(config.analyze, ["--no-pager"], { timeoutMs: 15_000 }),
    run(config.analyze, ["blame", "--no-pager"], { timeoutMs: 20_000 }),
  ]);

  const text = summary.stdout;
  const parsed = parseAnalyze(text);
  const blame = parseBlame(blameRes.stdout).slice(0, blameLimit);
  const error =
    !text.trim() && !summary.ok
      ? summary.stderr.trim() || `systemd-analyze 失败（code ${summary.code}）`
      : null;

  return { ...parsed, blame, error };
}

/** 读取日志（journalctl）。unit 为 null 表示该范围的全部日志。 */
export async function unitLogs(
  scope: ServiceScope,
  unit: string | null,
  lines: number,
): Promise<LogResult> {
  if (unit !== null && !isValidUnitName(unit)) throw new Error(`非法单元名：${unit}`);
  const n = Math.min(Math.max(Math.trunc(lines) || 100, 1), 5_000);

  const args = ["--no-pager", "-n", String(n), "-o", "short-iso"];
  if (unit === null) {
    if (scope === "user") args.push("--user");
  } else if (scope === "user") {
    args.push(`--user-unit=${unit}`);
  } else {
    args.push("-u", unit);
  }

  const res = await run(config.journalctl, args, { timeoutMs: 15_000 });
  return {
    unit,
    scope,
    lines: n,
    text: res.stdout,
    error: res.ok ? null : res.stderr.trim() || `journalctl 失败（code ${res.code}）`,
  };
}
