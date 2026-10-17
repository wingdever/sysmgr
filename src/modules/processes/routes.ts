import type { Route } from "../../core/types.ts";
import * as model from "./model.ts";

/**
 * processes 模块的 Controller 路由。命名空间：`/api/processes/`。
 *
 * **全只读**：进程列表与详情都是系统实时状态，实时查、不落库、不声明任何
 * `requiresRoot` 动作。本模块**不看、不改、不杀**任何进程——只观察。
 * 需要结束进程是**写操作**，本模块不做（`ports.kill` 至今仍只是声明，见 docs/api.md）。
 *
 * 详见 docs/processes.md。
 */

/** Linux 默认 `pid_max` 是 4194304；用它当上界，挡住荒唐的大数。 */
const MAX_PID = 4_194_304;

type Parsed<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

function fail(error: string, status = 400): { status: number; error: string } {
  return { status, error };
}

function parsePid(value: unknown): Parsed<number> {
  if (value === null || value === undefined || value === "") {
    return { ok: false, ...fail("pid 不能为空") };
  }
  const pid = Number(value);
  if (!Number.isInteger(pid) || pid <= 0 || pid > MAX_PID) {
    return { ok: false, ...fail(`pid 必须是 1..${MAX_PID} 的整数`) };
  }
  return { ok: true, value: pid };
}

export const processesRoutes: readonly Route[] = [
  {
    // 全机进程快照（实时扫描 /proc，不落库）。排序 / 筛选留给前端，避免来回请求。
    method: "GET",
    path: "/api/processes/list",
    handler: async () => ({ body: await model.listProcesses() }),
  },

  {
    // 单项详情：额外给 exe / cwd / 监听端口 / 祖先链 / 直接子进程。
    method: "GET",
    path: "/api/processes/item",
    handler: async (ctx) => {
      const pid = parsePid(ctx.url.searchParams.get("pid"));
      if (!pid.ok) return { status: pid.status, body: { error: pid.error } };
      const detail = await model.processDetail(pid.value);
      if (!detail) {
        return { status: 404, body: { error: `进程不存在或已退出：${pid.value}` } };
      }
      return { body: detail };
    },
  },
];
