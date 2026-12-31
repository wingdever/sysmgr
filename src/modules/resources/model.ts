import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { config } from "../../core/config.ts";
import { isValidUnitName, run } from "../../core/exec.ts";
import * as portsModel from "../ports/model.ts";
import * as processesModel from "../processes/model.ts";
import { sendAssignment } from "../proposals/dispatch.ts";
import type { AppProcessRef, HeavySnapshot, ResourceApp, ResourceAudit, UnitMeta } from "./types.ts";

// ---------------------------------------------------------------------------
// 纯函数：CPU 差分、按应用聚合、热点筛选
// ---------------------------------------------------------------------------

/** 由前后两次 /proc/<pid>/stat 的 CPU ticks 计算每进程瞬时 CPU%（窗口 dtSec）。 */
export function computeCpuByPid(
  prev: ReadonlyMap<number, number>,
  curr: ReadonlyMap<number, number>,
  dtSec: number,
  hz: number,
): Map<number, number> {
  const out = new Map<number, number>();
  if (dtSec <= 0 || hz <= 0) return out;
  for (const [pid, ticks] of curr) {
    const before = prev.get(pid);
    if (before === undefined) continue;
    const pct = ((ticks - before) / hz / dtSec) * 100;
    out.set(pid, Math.max(0, Math.round(pct * 10) / 10));
  }
  return out;
}

export interface AggregateInput {
  pid: number;
  name: string;
  user: string | null;
  rssBytes: number;
  startedAtMs: number | null;
  command: string;
}

export interface AggregateOptions {
  cpuByPid?: ReadonlyMap<number, number>;
  unitByPid?: ReadonlyMap<number, { unit: string; scope: "user" | "system" }>;
  portsByPid?: ReadonlyMap<number, string[]>;
  totalMemBytes?: number;
}

/** 把进程列表按「systemd 单元（优先）或进程名」聚合为应用级资源占用。 */
export function aggregateApps(procs: readonly AggregateInput[], opts: AggregateOptions = {}): ResourceApp[] {
  const totalMem = opts.totalMemBytes ?? totalmem();
  const groups = new Map<
    string,
    {
      app: ResourceApp;
      oldest: number | null;
    }
  >();
  for (const proc of procs) {
    const unitInfo = opts.unitByPid?.get(proc.pid);
    const key = unitInfo ? unitInfo.unit : `proc:${proc.name}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = {
        app: {
          key,
          label: unitInfo ? unitInfo.unit : proc.name,
          kind: unitInfo ? "unit" : "process",
          unit: unitInfo ? unitInfo.unit : null,
          scope: unitInfo ? unitInfo.scope : null,
          rssBytes: 0,
          cpuPercent: 0,
          memPercent: 0,
          processCount: 0,
          users: [],
          oldestStartedAt: null,
          topProcess: null,
          ports: [],
          unitMeta: null,
          heavyReasons: [],
        },
        oldest: null,
      };
      groups.set(key, entry);
    }
    const app = entry.app;
    const cpu = opts.cpuByPid?.get(proc.pid) ?? 0;
    app.rssBytes += proc.rssBytes;
    app.cpuPercent += cpu;
    app.processCount += 1;
    if (proc.user && !app.users.includes(proc.user)) app.users.push(proc.user);
    if (proc.startedAtMs !== null && (entry.oldest === null || proc.startedAtMs < entry.oldest)) {
      entry.oldest = proc.startedAtMs;
    }
    const ref: AppProcessRef = {
      pid: proc.pid,
      name: proc.name,
      command: proc.command,
      rssBytes: proc.rssBytes,
      cpuPercent: cpu,
      user: proc.user,
    };
    if (!app.topProcess || ref.rssBytes > app.topProcess.rssBytes) app.topProcess = ref;
    for (const p of opts.portsByPid?.get(proc.pid) ?? []) {
      if (!app.ports.includes(p)) app.ports.push(p);
    }
  }
  const apps = [...groups.values()].map(({ app, oldest }) => {
    app.oldestStartedAt = oldest;
    app.cpuPercent = Math.round(app.cpuPercent * 10) / 10;
    app.memPercent = totalMem > 0 ? Math.round((app.rssBytes / totalMem) * 1000) / 10 : 0;
    app.ports.sort();
    return app;
  });
  apps.sort((a, b) => b.rssBytes - a.rssBytes || b.cpuPercent - a.cpuPercent || a.key.localeCompare(b.key));
  return apps;
}

/** 标记达到阈值的热点应用（内存 ≥ memMb 或瞬时 CPU ≥ cpuPct）。 */
export function markHeavyApps(
  apps: ResourceApp[],
  thresholds: { memMb: number; cpuPct: number },
): { apps: ResourceApp[]; heavy: ResourceApp[] } {
  const memBytes = thresholds.memMb * 1024 * 1024;
  for (const app of apps) {
    const reasons: string[] = [];
    if (app.rssBytes >= memBytes) reasons.push("mem");
    if (app.cpuPercent >= thresholds.cpuPct) reasons.push("cpu");
    app.heavyReasons = reasons;
  }
  const heavy = apps
    .filter((app) => app.heavyReasons.length > 0)
    .sort((a, b) => b.cpuPercent - a.cpuPercent || b.rssBytes - a.rssBytes);
  return { apps, heavy };
}

// ---------------------------------------------------------------------------
// 采集：/proc ticks、cgroup 归属、端口、systemd 元数据
// ---------------------------------------------------------------------------

function readCpuTicks(): Map<number, number> {
  const ticks = new Map<number, number>();
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return ticks;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const parsed = processesModel.parseStat(readFileSync(`/proc/${name}/stat`, "utf8"));
      if (!parsed) continue;
      ticks.set(pid, parsed.utimeTicks + parsed.stimeTicks);
    } catch {
      // 进程已退出 / 无权限
    }
  }
  return ticks;
}

/** 从 /proc/<pid>/cgroup 提取所属 systemd 单元（user 或 system scope）。 */
export function parseCgroupUnit(cgroupText: string): { unit: string; scope: "user" | "system" } | null {
  const line = cgroupText
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("0::"));
  if (!line) return null;
  const path = line.slice(3);
  const parts = path.split("/").filter(Boolean);
  // 从后往前找 service 单元；忽略 session-*.scope / init.scope
  let unit: string | null = null;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i] as string;
    if (seg.endsWith(".service")) {
      unit = seg;
      break;
    }
  }
  if (!unit) return null;
  const scope = path.includes("user@") || path.includes("user.slice") ? "user" : "system";
  return { unit, scope };
}

function readUnitMap(pids: readonly number[]): Map<number, { unit: string; scope: "user" | "system" }> {
  const out = new Map<number, { unit: string; scope: "user" | "system" }>();
  for (const pid of pids) {
    try {
      const parsed = parseCgroupUnit(readFileSync(`/proc/${pid}/cgroup`, "utf8"));
      if (parsed && isValidUnitName(parsed.unit)) out.set(pid, parsed);
    } catch {
      // 无权限或进程已退出
    }
  }
  return out;
}

async function readPortsByPid(): Promise<Map<number, string[]>> {
  const map = new Map<number, string[]>();
  try {
    const { entries } = await portsModel.listListening();
    for (const entry of entries) {
      for (const proc of entry.processes) {
        const list = map.get(proc.pid) ?? [];
        const label = `${entry.protocol}/${entry.port}@${entry.address}`;
        if (!list.includes(label)) list.push(label);
        map.set(proc.pid, list);
      }
    }
  } catch {
    // 端口归属失败不影响聚合
  }
  return map;
}

async function readUnitMeta(unit: string, scope: "user" | "system"): Promise<UnitMeta | null> {
  const args = [
    ...(scope === "user" ? ["--user"] : []),
    "show",
    "--no-pager",
    "-p",
    "Id",
    "-p",
    "Description",
    "-p",
    "LoadState",
    "-p",
    "ActiveState",
    "-p",
    "SubState",
    "-p",
    "UnitFileState",
    "-p",
    "FragmentPath",
    unit,
  ];
  const result = await run(config.systemctl, args, { timeoutMs: 5_000 });
  if (!result.stdout.trim()) return null;
  const kv: Record<string, string> = {};
  for (const line of result.stdout.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) kv[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return {
    unit: kv["Id"] || unit,
    scope,
    description: kv["Description"] ?? "",
    loadState: kv["LoadState"] ?? "",
    activeState: kv["ActiveState"] ?? "",
    subState: kv["SubState"] ?? "",
    unitFileState: kv["UnitFileState"] ?? "",
    fragmentPath: kv["FragmentPath"] ?? "",
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let lastTicks: { at: number; ticks: Map<number, number> } | null = null;

/** 采样并聚合当前应用资源占用；首次或上次采样过久时做一次 ~500ms 的短窗口采样。 */
export async function collectResources(opts: { memMb?: number; cpuPct?: number; withUnitMeta?: boolean } = {}): Promise<HeavySnapshot> {
  const hz = await processesModel.clockTick();
  let prev = lastTicks;
  let t2 = Date.now();
  let ticks2 = readCpuTicks();
  if (!prev || t2 - prev.at < 800 || t2 - prev.at > 120_000) {
    const t1 = Date.now();
    const ticks1 = readCpuTicks();
    await sleep(500);
    t2 = Date.now();
    ticks2 = readCpuTicks();
    prev = { at: t1, ticks: ticks1 };
  }
  const dtSec = (t2 - prev.at) / 1000;
  const cpuByPid = computeCpuByPid(prev.ticks, ticks2, dtSec, hz);
  lastTicks = { at: t2, ticks: ticks2 };

  const base = await processesModel.listProcesses();
  const pids = base.items.map((item) => item.pid);
  const unitByPid = readUnitMap(pids);
  const portsByPid = await readPortsByPid();
  const totalMemBytes = totalmem();
  const memMb = Math.max(1, opts.memMb ?? config.heavyMemMb);
  const cpuPct = Math.max(0.1, opts.cpuPct ?? config.heavyCpuPct);

  const aggregated = aggregateApps(
    base.items.map((item) => ({
      pid: item.pid,
      name: item.name,
      user: item.user,
      rssBytes: item.rssBytes,
      startedAtMs: item.startedAtMs,
      command: item.command,
    })),
    { cpuByPid, unitByPid, portsByPid, totalMemBytes },
  );
  const { apps, heavy } = markHeavyApps(aggregated, { memMb, cpuPct });

  // 只对热点（或 Top 10）补 systemd 单元详情，避免大量 systemctl 调用
  if (opts.withUnitMeta !== false) {
    const enrichKeys = new Set(
      [...heavy, ...apps.slice(0, 10)].filter((a) => a.unit).map((a) => a.key),
    );
    for (const app of apps) {
      if (!app.unit || !app.scope || !enrichKeys.has(app.key)) continue;
      app.unitMeta = await readUnitMeta(app.unit, app.scope);
    }
  }

  return {
    sampledAt: Date.now(),
    windowMs: Math.round(dtSec * 1000),
    totalMemBytes,
    thresholds: { memMb, cpuPct },
    apps: apps.slice(0, 30),
    heavy,
  };
}

// ---------------------------------------------------------------------------
// 审计：推给 CodeBuddy 识别热点应用、写专门文档、给处理建议
// ---------------------------------------------------------------------------

export function buildAuditPrompt(focus: ResourceApp[], docPath: string, note: string): string {
  const cli = `node ${config.projectRoot}/src/cli.ts`;
  return [
    "你是资源审计助手。sysmgr 找出了当前资源占用较多 / 活跃量较大的应用，请你识别它们并编写一份专门的 Markdown 文档，给出处理建议。",
    "",
    `目标文档路径：${docPath}`,
    "请用 Write 工具把完整文档写入该路径（目录已存在）；同时把主要结论作为最终报告返回。",
    note ? `补充说明：${note}` : "",
    "",
    "热点应用快照（JSON）：",
    "```json",
    JSON.stringify(focus, null, 2),
    "```",
    "",
    "要求：",
    "1. 只读调查：通过 systemd 单元（systemctl cat/show）、进程 cmdline/cwd、监听端口、项目目录与文档、日志等，弄清每个应用是什么、属于哪个项目、为何在运行。",
    "2. 对每个应用给出：身份识别、运行方式、资源占用（内存/CPU/端口/进程数）、是否可能为用户所需、处理建议（保留 / 可关闭 / 降级 / 观察）。",
    "3. 例如若某个应用（如 hermes-gateway）看起来用户并不需要，可明确写出「如果不需要可以关闭」以及对应的关闭方式（单元名、stop/disable 命令）和影响。",
    "4. 不要实际停止/禁用/删除任何服务或文件，不要改配置；只写文档与建议。",
    `5. 若建议属于动作清单里 approval 级的动作（如 services.stop / services.disable），可选用 \`${cli} proposals submit --action services.stop --args '{"unit":"<单元>"}' --facts '[]' --analysis '<依据>' --rollback '<恢复方式>' --source codebuddy-resource-audit\` 提交一条提议供用户审批；不要自行批准或执行。`,
    "6. 文档用中文：包含概览、逐应用分析（表格/小节）、建议汇总（保留/可关闭/观察），并注明调查时间。",
  ]
    .filter((line, idx) => !(idx === 5 && line === "" && !note))
    .join("\n");
}

interface AuditRow {
  id: number;
  created_at: number;
  assignment_id: string | null;
  doc_path: string;
  focus: string;
  status: string;
  note: string;
}

function rowToAudit(row: AuditRow): ResourceAudit {
  let docSizeBytes = 0;
  let docUpdatedAt: number | null = null;
  let docExists = false;
  try {
    const stats = statSync(row.doc_path);
    docExists = stats.isFile();
    docSizeBytes = stats.size;
    docUpdatedAt = Math.round(stats.mtimeMs);
  } catch {
    docExists = false;
  }
  let focus: ResourceApp[] = [];
  try {
    focus = JSON.parse(row.focus) as ResourceApp[];
  } catch {
    focus = [];
  }
  let status = row.status as ResourceAudit["status"];
  if (status === "dispatched" && docExists) status = "ready";
  return {
    id: row.id,
    createdAt: row.created_at,
    assignmentId: row.assignment_id,
    docPath: row.doc_path,
    focus,
    status,
    note: row.note,
    docSizeBytes,
    docUpdatedAt,
    docExists,
  };
}

/** 启动一次资源审计：采集热点 → 落库 → 派工给 CodeBuddy。 */
export async function startAudit(
  db: DatabaseSync,
  note = "",
  opts: { memMb?: number; cpuPct?: number; send?: typeof sendAssignment } = {},
): Promise<ResourceAudit> {
  const snapshot = await collectResources({ memMb: opts.memMb, cpuPct: opts.cpuPct });
  const focus = snapshot.heavy.length > 0 ? snapshot.heavy : snapshot.apps.slice(0, 5);
  mkdirSync(config.auditDir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const docPath = join(config.auditDir, `${stamp}-resource-audit.md`);
  const assignmentId = `sysmgr-resource-audit-${now}`;
  const insert = db
    .prepare(
      "INSERT INTO resource_audit (created_at, assignment_id, doc_path, focus, status, note) VALUES (?, ?, ?, ?, 'dispatched', ?)",
    )
    .run(now, assignmentId, docPath, JSON.stringify(focus), note.slice(0, 500));
  const id = Number(insert.lastInsertRowid);
  const send = opts.send ?? sendAssignment;
  const prompt = buildAuditPrompt(focus, docPath, note);
  const outcome = await send({
    assignmentId,
    prompt,
    workspaceId: config.auditWorkspaceId,
    instance: config.auditInstance,
  });
  if (!outcome.ok) {
    db.prepare("UPDATE resource_audit SET status = 'failed' WHERE id = ?").run(id);
  }
  return getAudit(db, id) as ResourceAudit;
}

export function listAudits(db: DatabaseSync, limit = 50): ResourceAudit[] {
  const rows = db
    .prepare("SELECT * FROM resource_audit ORDER BY id DESC LIMIT ?")
    .all(Math.min(200, Math.max(1, Math.round(limit)))) as unknown as AuditRow[];
  return rows.map(rowToAudit);
}

export function getAudit(db: DatabaseSync, id: number): ResourceAudit | null {
  const row = db.prepare("SELECT * FROM resource_audit WHERE id = ?").get(id) as AuditRow | undefined;
  return row ? rowToAudit(row) : null;
}

/** 读取审计文档正文（不存在返回 null）。 */
export function readAuditDoc(audit: ResourceAudit): string | null {
  if (!existsSync(audit.docPath)) return null;
  try {
    return readFileSync(audit.docPath, "utf8");
  } catch {
    return null;
  }
}

export { existsSync as auditFileExists };
