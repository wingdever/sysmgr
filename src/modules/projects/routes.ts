import type { Route } from "../../core/types.ts";
import * as store from "./store.ts";
import type { ProjectInput } from "./types.ts";

/** projects 模块的 Controller 路由。命名空间：/api/projects/ */

function badRequest(message: string) {
  return { status: 400, body: { error: message } } as const;
}

/** 校验结果：要么是值，要么是错误信息（避免"路径字符串"与"错误信息"混淆）。 */
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** path 可空；给了就必须是绝对路径（用于按进程 cwd 归项目）。 */
function parsePath(value: unknown): Parsed<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  const path = String(value).trim();
  if (!path) return { ok: true, value: null };
  if (path.length > 500) return { ok: false, error: "path 过长（≤500 字符）" };
  if (!path.startsWith("/")) return { ok: false, error: "path 必须是绝对路径（以 / 开头）" };
  return { ok: true, value: path.replace(/\/+$/, "") || "/" };
}

/** 校验并规整"创建项目"的请求体。 */
function parseCreate(body: unknown): Parsed<ProjectInput> {
  if (typeof body !== "object" || body === null) return { ok: false, error: "请求体必须是 JSON 对象" };
  const raw = body as Record<string, unknown>;

  const name = String(raw.name ?? "").trim();
  if (!name) return { ok: false, error: "name（项目名）不能为空" };
  if (name.length > 100) return { ok: false, error: "name 过长（≤100 字符）" };

  const description = typeof raw.description === "string" ? raw.description.slice(0, 2000) : "";
  const path = parsePath(raw.path);
  if (!path.ok) return path;

  return { ok: true, value: { name, description, path: path.value } };
}

function parseId(raw: string | undefined): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const projectRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/projects",
    handler: (ctx) => ({ body: { items: store.listProjects(ctx.db) } }),
  },

  {
    method: "GET",
    path: "/api/projects/:id",
    handler: (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("项目 id 不合法");
      const project = store.getProject(ctx.db, id);
      if (!project) return { status: 404, body: { error: "项目不存在" } };
      return { body: { project } };
    },
  },

  {
    method: "POST",
    path: "/api/projects",
    handler: (ctx) => {
      const parsed = parseCreate(ctx.body);
      if (!parsed.ok) return badRequest(parsed.error);
      try {
        return { status: 201, body: { project: store.createProject(ctx.db, parsed.value) } };
      } catch (error) {
        return { status: 409, body: { error: (error as Error).message } };
      }
    },
  },

  {
    method: "PUT",
    path: "/api/projects/:id",
    handler: (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("项目 id 不合法");
      if (typeof ctx.body !== "object" || ctx.body === null) {
        return badRequest("请求体必须是 JSON 对象");
      }
      const raw = ctx.body as Record<string, unknown>;

      const patch: Partial<ProjectInput> = {};
      if (raw.name !== undefined) {
        const name = String(raw.name).trim();
        if (!name) return badRequest("name（项目名）不能为空");
        if (name.length > 100) return badRequest("name 过长（≤100 字符）");
        patch.name = name;
      }
      if (raw.description !== undefined) {
        patch.description = String(raw.description).slice(0, 2000);
      }
      if (raw.path !== undefined) {
        const path = parsePath(raw.path);
        if (!path.ok) return badRequest(path.error);
        patch.path = path.value;
      }

      try {
        const project = store.updateProject(ctx.db, id, patch);
        if (!project) return { status: 404, body: { error: "项目不存在" } };
        return { body: { project } };
      } catch (error) {
        return { status: 409, body: { error: (error as Error).message } };
      }
    },
  },

  {
    // 删除项目：关联端口的登记保留，仅解除归属（ON DELETE SET NULL）。
    method: "DELETE",
    path: "/api/projects/:id",
    handler: (ctx) => {
      const id = parseId(ctx.params.id);
      if (id === null) return badRequest("项目 id 不合法");
      return { body: { deleted: store.deleteProject(ctx.db, id) } };
    },
  },
];
