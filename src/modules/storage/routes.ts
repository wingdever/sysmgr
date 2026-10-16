import { statSync } from "node:fs";
import type { Route } from "../../core/types.ts";
import * as model from "./model.ts";

/**
 * storage 模块的 Controller 路由。命名空间：`/api/storage/`。
 *
 * **全只读**：磁盘、分区、挂载、目录占用都是系统状态，实时查、不落库、
 * 不声明任何 `requiresRoot` 动作。没有一张表，因此也不需要迁移。
 *
 * `path` 用查询参数而不是路径段（与 unmanaged / services 同一考虑：
 * 绝对路径含 `/`，放进路径段会与路由的"按段匹配"冲突）。
 */

const MAX_PATH = 500;
const DEFAULT_LIMIT = 100;
const MIN_LIMIT = 5;
const MAX_LIMIT = 500;

type Parsed<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

function fail(error: string, status = 400): { status: number; error: string } {
  return { status, error };
}

/** 目录路径校验：必须绝对、无 `..`、当前存在、且确实是目录。 */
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
  if (!isDirectory) return { ok: false, ...fail("path 必须是目录") };
  return { ok: true, value: path.replace(/\/+$/, "") || "/" };
}

function parseLimit(value: unknown): Parsed<number> {
  if (value === null || value === undefined || value === "") return { ok: true, value: DEFAULT_LIMIT };
  const limit = Number(value);
  if (!Number.isInteger(limit)) return { ok: false, ...fail("limit 必须是整数") };
  if (limit < MIN_LIMIT || limit > MAX_LIMIT) {
    return { ok: false, ...fail(`limit 必须在 ${MIN_LIMIT}..${MAX_LIMIT} 之间`) };
  }
  return { ok: true, value: limit };
}

/** 把模型层的异常转成 HTTP 结果（只读模块，错误都以正文形式说清楚原因）。 */
function failure(error: unknown): { status: number; body: { error: string } } {
  if (error instanceof model.DuBusyError) {
    return { status: 409, body: { error: error.message } };
  }
  return { status: 500, body: { error: (error as Error).message } };
}

export const storageRoutes: readonly Route[] = [
  {
    // 块设备树（**含未挂载的分区**）+ 汇总数字。这是本模块的头号理由。
    method: "GET",
    path: "/api/storage/disks",
    handler: async () => {
      try {
        return { body: await model.listDisks() };
      } catch (error) {
        return failure(error);
      }
    },
  },

  {
    // 挂载点 + 用量。伪文件系统（proc/tmpfs/cgroup…）标 `pseudo`，由界面决定折不折。
    method: "GET",
    path: "/api/storage/mounts",
    handler: async () => {
      try {
        return { body: await model.listMounts() };
      } catch (error) {
        return failure(error);
      }
    },
  },

  {
    // ★ 慢操作：某个目录的**一层**占用（`du`，大目录几十秒；同一时刻只允许一次）。
    method: "GET",
    path: "/api/storage/usage",
    handler: async (ctx) => {
      const path = parsePath(ctx.url.searchParams.get("path"));
      if (!path.ok) return { status: path.status, body: { error: path.error } };
      const limit = parseLimit(ctx.url.searchParams.get("limit"));
      if (!limit.ok) return { status: limit.status, body: { error: limit.error } };

      try {
        return { body: await model.usageFor(path.value, limit.value) };
      } catch (error) {
        return failure(error);
      }
    },
  },
];
