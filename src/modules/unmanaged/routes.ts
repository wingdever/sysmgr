import { statSync } from "node:fs";
import type { Route } from "../../core/types.ts";
import { createProject, getProject } from "../projects/store.ts";
import * as model from "./model.ts";
import * as store from "./store.ts";
import type { Verdict } from "./types.ts";

/**
 * unmanaged 模块的 Controller 路由。命名空间：/api/unmanaged/
 *
 * 写操作全部只落 SQLite（结论 / 备注 / 归属项目），**不需要任何特权**——
 * 因此本模块**没有** `requiresRoot` 动作声明，与系统的关系纯只读。
 * 唯一一个"改变系统"的写是「登记为项目」：它往 `project` 表插一行，
 * 与 ports 模块"采纳项目建议"是同一条既有路径（见 docs/unmanaged.md）。
 *
 * 路径用查询参数而不是路径段：候选都是绝对路径，含 `/`，放进路径段会与
 * 路由的"按段匹配"冲突（与 /api/services/logs?unit= 同一考虑）。
 */

const MAX_PATH = 500;
const MAX_NOTE = 2000;

type Parsed<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

function fail(error: string, status = 400): { status: number; error: string } {
  return { status, error };
}

function parseProjectId(value: unknown): Parsed<number | null> {
  if (value === null || value === undefined) return { ok: true, value: null };
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, ...fail("projectId 必须是正整数或 null") };
  return { ok: true, value: id };
}

/**
 * 候选路径校验：必须绝对、无 `..`、**当前存在**。
 * "存在"这一条挡掉了拼错的路径与已经删掉的目录——否则挂靠表会慢慢变成垃圾堆。
 * （想给已删除的目录清理记录用 `DELETE /api/unmanaged/record`。）
 */
function parsePath(value: unknown, options: { mustBeDir?: boolean } = {}): Parsed<string> {
  if (typeof value !== "string" || !value.trim()) return { ok: false, ...fail("path 不能为空") };
  const path = value.trim();
  if (path.length > MAX_PATH) return { ok: false, ...fail(`path 过长（≤${MAX_PATH} 字符）`) };
  if (!path.startsWith("/")) return { ok: false, ...fail("path 必须是绝对路径（以 / 开头）") };
  if (path.split("/").includes("..")) return { ok: false, ...fail("path 不能包含 ..") };

  let isDirectory: boolean;
  try {
    isDirectory = statSync(path).isDirectory();
  } catch {
    return { ok: false, ...fail(`路径不存在或无法访问：${path}`, 404) };
  }
  if (options.mustBeDir && !isDirectory) return { ok: false, ...fail("path 必须是目录") };

  return { ok: true, value: path.replace(/\/+$/, "") || "/" };
}

function body(ctx: { body: unknown }): Record<string, unknown> {
  return typeof ctx.body === "object" && ctx.body !== null
    ? (ctx.body as Record<string, unknown>)
    : {};
}

export const unmanagedRoutes: readonly Route[] = [
  {
    // 候选清单（实时扫描 + 证据归类 + 库里结论）。不落库。
    method: "GET",
    path: "/api/unmanaged/inventory",
    handler: async (ctx) => ({ body: await model.inventory(ctx.db) }),
  },

  {
    // 单项详情：额外给大小（**必须显式要** ?size=1，因为 du 可能很慢）、
    // 监听端口、同名项目提醒。
    method: "GET",
    path: "/api/unmanaged/item",
    handler: async (ctx) => {
      const path = parsePath(ctx.url.searchParams.get("path"));
      if (!path.ok) return { status: path.status, body: { error: path.error } };
      const withSize = ctx.url.searchParams.get("size") === "1";
      const detail = await model.itemDetail(ctx.db, path.value, { withSize });
      if (!detail) return { status: 404, body: { error: `不是候选：${path.value}` } };
      return { body: detail };
    },
  },

  {
    // ★ 写：结论。verdict=null 且无备注/归属时，记录会被自动删除（回到未确认）。
    method: "POST",
    path: "/api/unmanaged/verdict",
    handler: (ctx) => {
      const raw = body(ctx);
      const path = parsePath(raw.path);
      if (!path.ok) return { status: path.status, body: { error: path.error } };

      const verdictRaw = raw.verdict;
      let verdict: Verdict | null;
      if (verdictRaw === null || verdictRaw === undefined) verdict = null;
      else if (verdictRaw === "keep" || verdictRaw === "cleanup") verdict = verdictRaw;
      else return { status: 400, body: { error: "verdict 必须是 keep / cleanup / null" } };

      return { body: { record: store.upsertRecord(ctx.db, path.value, { verdict }) } };
    },
  },

  {
    // ★ 写：备注 + 归属项目（两者可分别或一起改；省略即保持原值）。
    method: "POST",
    path: "/api/unmanaged/associate",
    handler: (ctx) => {
      const raw = body(ctx);
      const path = parsePath(raw.path);
      if (!path.ok) return { status: path.status, body: { error: path.error } };

      const patch: store.RecordPatch = {};

      if (raw.note !== undefined) {
        const note = String(raw.note ?? "").slice(0, MAX_NOTE);
        patch.note = note;
      }

      if (raw.projectId !== undefined) {
        const projectId = parseProjectId(raw.projectId);
        if (!projectId.ok) return { status: projectId.status, body: { error: projectId.error } };
        if (projectId.value !== null && !getProject(ctx.db, projectId.value)) {
          return { status: 404, body: { error: `项目不存在：#${projectId.value}` } };
        }
        patch.projectId = projectId.value;
      }

      return { body: { record: store.upsertRecord(ctx.db, path.value, patch) } };
    },
  },

  {
    // ★ 写：把候选登记为项目（写 `project` 表；与 ports"采纳项目建议"同一条路径）。
    // 登记后该路径即被归类为 `project`，自动从未托管清单里退出。
    method: "POST",
    path: "/api/unmanaged/register-project",
    handler: (ctx) => {
      const raw = body(ctx);
      const path = parsePath(raw.path, { mustBeDir: true });
      if (!path.ok) return { status: path.status, body: { error: path.error } };

      const name = String(raw.name ?? "").trim() || path.value.split("/").pop() || path.value;
      if (name.length > 100) return { status: 400, body: { error: "name 过长（≤100 字符）" } };
      const description =
        typeof raw.description === "string" ? raw.description.slice(0, MAX_NOTE) : "";

      try {
        const project = createProject(ctx.db, { name, description, path: path.value });
        return { status: 201, body: { project } };
      } catch (error) {
        return { status: 409, body: { error: (error as Error).message } };
      }
    },
  },

  {
    // 清除记录（给"目录已被删掉、记录还在"的收尾用）。不做存在性校验。
    method: "DELETE",
    path: "/api/unmanaged/record",
    handler: (ctx) => {
      const raw = ctx.url.searchParams.get("path") ?? "";
      const path = raw.trim();
      if (!path || path.length > MAX_PATH || !path.startsWith("/")) {
        return { status: 400, body: { error: "path 必须是绝对路径" } };
      }
      return { body: { deleted: store.deleteRecord(ctx.db, path.replace(/\/+$/, "") || "/") } };
    },
  },
];
