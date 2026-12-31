import { config } from "../../core/config.ts";
import { isValidUnitName } from "../../core/exec.ts";
import type { ServiceScope } from "./types.ts";

/**
 * systemd 单元的**控制面**：把 `(scope, verb, unit)` 变成一条 argv 命令。
 *
 * 这是**唯一**的构造来源，同时被两处使用：
 * - services 模块的路由（user 范围由本进程直接执行，免 root）；
 * - 特权助手的白名单动作表（system 范围，见 src/helper/actions.ts）。
 *
 * 因此"用户级能做什么"与"系统级能做什么"的 argv 完全一致，不会漂移。
 * 本文件是**纯函数**、无副作用，故被 root 进程加载也是安全的。
 */

/** 允许的动词（同时是 API 与助手的白名单）。 */
export const SERVICE_VERBS = [
  "start",
  "stop",
  "restart",
  "reload",
  "enable",
  "disable",
  "reset-failed",
] as const;

export type ServiceVerb = (typeof SERVICE_VERBS)[number];

/**
 * 需要等待 systemd 作业完成的动词。
 * 这些动词加 `--no-block`：立即返回、作业在后台推进，
 * 避免一个卡住的服务把 HTTP 请求拖到超时；前端随后刷新状态即可。
 * 参数错误（单元名/动词）在此之前就被拒掉，所以 `--no-block` 不会掩盖错误。
 */
export const JOB_VERBS: readonly ServiceVerb[] = ["start", "stop", "restart", "reload"];

export function isServiceVerb(value: string): value is ServiceVerb {
  return (SERVICE_VERBS as readonly string[]).includes(value);
}

/** 一条可直接交给 `execFile` 的命令（绝不经过 shell）。 */
export interface PreparedCommand {
  bin: string;
  argv: string[];
  timeoutMs: number;
  /** 额外环境变量（root-user 范围操作 root 的用户级 systemd 时使用）。 */
  env?: Record<string, string>;
}

/** 构造命令；单元名或动词不合法时返回错误字符串（调用方据此拒绝执行）。 */
export function buildUnitCommand(
  scope: ServiceScope | "root-user",
  verb: string,
  unit: string,
): PreparedCommand | string {
  if (!isServiceVerb(verb)) {
    return `不支持的动词：${verb}（可用：${SERVICE_VERBS.join(", ")}）`;
  }
  if (!isValidUnitName(unit)) {
    return `非法单元名：${JSON.stringify(unit)}`;
  }

  const isUser = scope === "user" || scope === "root-user";
  const argv = [...(isUser ? ["--user"] : []), verb];
  if (JOB_VERBS.includes(verb)) argv.push("--no-block");
  argv.push("--no-pager", "--no-ask-password", unit);

  const command: PreparedCommand = { bin: config.systemctl, argv, timeoutMs: 20_000 };
  if (scope === "root-user") {
    // root 自己的用户级 systemd 实例（如 openclaw-gateway.service）
    command.env = {
      XDG_RUNTIME_DIR: "/run/user/0",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/0/bus",
    };
  }
  return command;
}
