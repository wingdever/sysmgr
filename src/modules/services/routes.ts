import { run, isValidUnitName } from "../../core/exec.ts";
import { agentAvailable, agentHint, agentSocket, callAgent } from "../../core/privileged.ts";
import type { Route } from "../../core/types.ts";
import { buildUnitCommand, isServiceVerb, SERVICE_VERBS } from "./control.ts";
import * as model from "./model.ts";
import type { ActionOutcome, AgentStatus, ServiceScope, UnitCounts } from "./types.ts";

/**
 * services 模块的 Controller 路由。命名空间：/api/services/
 *
 * 这是本项目**第一个写操作**，也是特权助手的第一位使用者：
 * - **user 范围**：本进程就是那个用户，直接 `systemctl --user …`，**无需 root**；
 * - **system 范围**：转发给特权助手（root），本进程绝不提权。
 *
 * 关闭 scope 的默认值：`list` 默认 `all`，`unit`/`timers`/`logs` 默认 `system`。
 */

function badRequest(message: string) {
  return { status: 400, body: { error: message } } as const;
}

function parseScope(value: string | null, fallback: ServiceScope): ServiceScope | null {
  if (value === null) return fallback;
  return value === "system" || value === "user" ? value : null;
}

/** units 端点额外接受 `all`（合并两个范围）。 */
function parseScopeOrAll(value: string | null): ServiceScope | "all" | null {
  if (value === null) return "all";
  return value === "system" || value === "user" || value === "all" ? value : null;
}

function agentStatus(): AgentStatus {
  const available = agentAvailable();
  return { available, socket: agentSocket(), hint: available ? "" : agentHint() };
}

/** 把一次执行结果整理成统一的 ActionOutcome。 */
function outcome(
  base: { scope: ServiceScope; unit: string; verb: string; via: "direct" | "agent" },
  result: { ok: boolean; code: number; stdout: string; stderr: string },
): ActionOutcome {
  const timedOut = !result.ok && result.code === 1 && !result.stderr.trim() && !result.stdout.trim();
  return {
    ...base,
    ok: result.ok,
    code: result.code,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
    ...(timedOut ? { note: "命令未返回任何输出（可能被超时终止或仍在进行），请刷新确认状态。" } : {}),
  };
}

export const serviceRoutes: readonly Route[] = [
  {
    // 单元清单（实时）。scope=all 时合并系统与用户两个范围。
    method: "GET",
    path: "/api/services/units",
    handler: async (ctx) => {
      const scope = parseScopeOrAll(ctx.url.searchParams.get("scope"));
      if (scope === null) return badRequest("scope 必须是 all / system / user");

      if (scope === "all") {
        const data = await model.listAllUnits();
        return { body: { ...data, items: data.units, agent: agentStatus() } };
      }
      const data = await model.listUnits(scope);
      const perScope: Partial<Record<ServiceScope, UnitCounts>> = {};
      perScope[scope] = data.counts;
      return {
        body: { scope, counts: data.counts, perScope, items: data.units, agent: agentStatus() },
      };
    },
  },

  {
    // 单个单元的详情（systemctl show 的原始属性 + 关键属性）。
    method: "GET",
    path: "/api/services/unit/:unit",
    handler: async (ctx) => {
      const scope = parseScope(ctx.url.searchParams.get("scope"), "system");
      if (scope === null) return badRequest("scope 必须是 system / user");
      const unit = ctx.params.unit ?? "";
      // 非法名先挡掉（否则会以 500 暴露 model 层的校验异常）
      if (!isValidUnitName(unit)) return badRequest(`非法单元名：${unit}`);
      const detail = await model.unitDetail(scope, unit);
      if ((detail.props.LoadState?.[0] ?? "") === "not-found") {
        return { status: 404, body: { error: `单元不存在：${unit}` } };
      }
      return { body: detail };
    },
  },

  {
    method: "GET",
    path: "/api/services/timers",
    handler: async (ctx) => {
      const scope = parseScope(ctx.url.searchParams.get("scope"), "system");
      if (scope === null) return badRequest("scope 必须是 system / user");
      return { body: { scope, items: await model.listTimers(scope) } };
    },
  },

  {
    // 启动耗时（systemd-analyze + blame）。只对系统范围有意义。
    method: "GET",
    path: "/api/services/boot",
    handler: async () => ({ body: await model.bootTiming() }),
  },

  {
    // 日志（journalctl）。unit 省略表示该范围的全部日志。
    method: "GET",
    path: "/api/services/logs",
    handler: async (ctx) => {
      const scope = parseScope(ctx.url.searchParams.get("scope"), "system");
      if (scope === null) return badRequest("scope 必须是 system / user");
      const rawUnit = (ctx.url.searchParams.get("unit") ?? "").trim();
      if (rawUnit && !isValidUnitName(rawUnit)) return badRequest(`非法单元名：${rawUnit}`);
      const lines = Number(ctx.url.searchParams.get("lines") ?? 200);
      return { body: await model.unitLogs(scope, rawUnit || null, lines) };
    },
  },

  {
    // ★ 写操作：启停/重启/启用禁用/重置失败。
    method: "POST",
    path: "/api/services/action",
    handler: async (ctx) => {
      const raw = (typeof ctx.body === "object" && ctx.body !== null ? ctx.body : {}) as Record<
        string,
        unknown
      >;

      const scopeRaw = typeof raw.scope === "string" ? raw.scope : "";
      if (scopeRaw !== "system" && scopeRaw !== "user") {
        return badRequest("scope 必须是 system 或 user");
      }
      const scope: ServiceScope = scopeRaw;

      const verb = typeof raw.verb === "string" ? raw.verb : "";
      const unit = typeof raw.unit === "string" ? raw.unit : "";

      if (!isServiceVerb(verb)) {
        return badRequest(`不支持的动词：${verb}。可用动词：${SERVICE_VERBS.join(", ")}`);
      }
      const command = buildUnitCommand(scope, verb, unit);
      if (typeof command === "string") return badRequest(command);

      const base = { scope, unit, verb } as const;

      if (scope === "user") {
        // 免 root：操作自己会话的用户级单元。
        const result = await run(command.bin, command.argv, { timeoutMs: command.timeoutMs });
        return { body: outcome({ ...base, via: "direct" }, result) };
      }

      // system 范围：必须经特权助手（本进程绝不提权）。
      if (!agentAvailable()) {
        return { status: 503, body: { error: agentHint() } };
      }
      const reply = await callAgent({ action: `services.${verb}`, args: { unit } }, 30_000);
      if (reply.error) {
        return { status: 502, body: { error: `特权助手拒绝了该动作：${reply.error}` } };
      }
      return { body: outcome({ ...base, via: "agent" }, reply) };
    },
  },
];
