import { statSync } from "node:fs";
import type { Route } from "../../core/types.ts";
import { getProject } from "../projects/store.ts";
import * as model from "./model.ts";
import * as store from "./store.ts";

/**
 * unmanaged-services 模块的 Controller 路由。命名空间：/api/unmanaged-services/
 *
 * **本模块只读观察系统**：不启停服务、不碰系统文件。唯一的写操作是往自己的
 * SQLite 记"用户知识"（用途备注 / 启动方式 / 归属项目），因此**没有** `requiresRoot`
 * 动作声明。真要在系统里启停，去 `services` 模块（用户级单元免 root）。
 * 详见 docs/unmanaged-services.md。
 *
 * 路径用查询参数而不是路径段：候选都是含 `/` 的绝对路径（与 /api/unmanaged/ 同一考虑）。
 */

const MAX_PATH = 500;
const MAX_NOTE = 2000;
const MAX_HINT = 500;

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
 * 候选路径校验：必须绝对、无 `..`、**当前存在且是目录**。
 * （服务是目录；想清理已删除目录的记录用 `DELETE /api/unmanaged-services/record`。）
 */
function parsePath(value: unknown): Parsed<string> {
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
  if (!isDirectory) return { ok: false, ...fail("path 必须是一个目录") };

  return { ok: true, value: path.replace(/\/+$/, "") || "/" };
}

function body(ctx: { body: unknown }): Record<string, unknown> {
  return typeof ctx.body === "object" && ctx.body !== null
    ? (ctx.body as Record<string, unknown>)
    : {};
}

export const unmanagedServiceRoutes: readonly Route[] = [
  {
    // 服务清单（实时扫描 + 现场判定 + 库里的用户知识）。不落库。
    method: "GET",
    path: "/api/unmanaged-services/inventory",
    handler: async (ctx) => ({ body: await model.inventory(ctx.db) }),
  },

  {
    // 单项详情：额外给大小（**必须显式要** ?size=1，因为 du 可能很慢）与同名项目提醒。
    method: "GET",
    path: "/api/unmanaged-services/item",
    handler: async (ctx) => {
      const path = parsePath(ctx.url.searchParams.get("path"));
      if (!path.ok) return { status: path.status, body: { error: path.error } };
      const withSize = ctx.url.searchParams.get("size") === "1";
      const detail = await model.itemDetail(ctx.db, path.value, { withSize });
      if (!detail) return { status: 404, body: { error: `不是候选服务：${path.value}` } };
      return { body: detail };
    },
  },

  {
    // ★ 写：备注 / 启动方式 / 归属项目（省略的字段保持原值；全空则记录被自动删除）。
    method: "POST",
    path: "/api/unmanaged-services/associate",
    handler: (ctx) => {
      const raw = body(ctx);
      const path = parsePath(raw.path);
      if (!path.ok) return { status: path.status, body: { error: path.error } };

      const patch: store.RecordPatch = {};

      if (raw.note !== undefined) {
        patch.note = String(raw.note ?? "").slice(0, MAX_NOTE);
      }

      if (raw.startHint !== undefined) {
        patch.startHint = String(raw.startHint ?? "").slice(0, MAX_HINT);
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
    // 清除记录（给"目录已被删掉、记录还在"的收尾用）。不做存在性校验。
    method: "DELETE",
    path: "/api/unmanaged-services/record",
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
