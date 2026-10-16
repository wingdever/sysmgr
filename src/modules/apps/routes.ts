import type { Route } from "../../core/types.ts";
import { getProject } from "../projects/store.ts";
import * as model from "./model.ts";
import * as store from "./store.ts";

/** apps 模块的 Controller 路由。命名空间：/api/apps/ */

function badRequest(message: string) {
  return { status: 400, body: { error: message } } as const;
}

/** 校验结果：要么是值，要么是错误信息。 */
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_PATHS = 200;

/** 解析"指派 desktop → 项目"的请求体（接受 `paths` 数组，或单个 `path`）。 */
function parseAssignInput(body: unknown): Parsed<{ paths: string[]; projectId: number | null }> {
  if (typeof body !== "object" || body === null) return { ok: false, error: "请求体必须是 JSON 对象" };
  const raw = body as Record<string, unknown>;

  const rawPaths = raw.paths ?? (raw.path !== undefined ? [raw.path] : undefined);
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
    return { ok: false, error: "paths 必须是非空字符串数组" };
  }
  if (rawPaths.length > MAX_PATHS) return { ok: false, error: `一次最多指派 ${MAX_PATHS} 个启动项` };

  const paths: string[] = [];
  for (const item of rawPaths) {
    const path = String(item ?? "").trim();
    if (!path.startsWith("/")) return { ok: false, error: "path 必须是绝对路径（以 / 开头）" };
    if (path.length > 500) return { ok: false, error: "path 过长（≤500 字符）" };
    if (!path.endsWith(".desktop")) return { ok: false, error: "path 必须以 .desktop 结尾" };
    paths.push(path);
  }

  let projectId: number | null = null;
  if (raw.projectId !== undefined && raw.projectId !== null) {
    const id = typeof raw.projectId === "number" ? Math.trunc(raw.projectId) : NaN;
    if (!Number.isInteger(id) || id < 1) return { ok: false, error: "projectId 必须是正整数或 null" };
    projectId = id;
  }

  return { ok: true, value: { paths: [...new Set(paths)], projectId } };
}

export const appRoutes: readonly Route[] = [
  {
    // 应用视图：主体（包 / 目录 / 项目）× 界面面（desktop / 端口）的实时聚合。
    // `hidden=1` 时附带 NoDisplay（无菜单项）条目。详见 docs/apps.md。
    method: "GET",
    path: "/api/apps",
    handler: async (ctx) => ({
      body: await model.listApps(ctx.db, {
        includeNoDisplay: ctx.url.searchParams.get("hidden") === "1",
      }),
    }),
  },
  {
    // 手工指派"某组 desktop 启动项 → 项目"（只改归属；`projectId: null` 即解除）。
    // 应用归属的写入收口在本模块（desktop 表由 apps 拥有），与 ports.associate 同构。
    method: "POST",
    path: "/api/apps/assign",
    handler: (ctx) => {
      const parsed = parseAssignInput(ctx.body);
      if (!parsed.ok) return badRequest(parsed.error);
      const { paths, projectId } = parsed.value;

      if (projectId === null) {
        const removed = store.deleteAssignments(ctx.db, paths);
        return { body: { ok: true, projectId: null, updated: 0, removed } };
      }
      if (!getProject(ctx.db, projectId)) return badRequest(`项目 #${projectId} 不存在`);
      for (const path of paths) store.upsertAssignment(ctx.db, path, projectId);
      return { status: 201, body: { ok: true, projectId, updated: paths.length, removed: 0 } };
    },
  },
];
