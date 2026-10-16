import type { ActionSpec, Module, SummaryItem } from "../../core/types.ts";
import { SERVICE_VERBS, type ServiceVerb } from "./control.ts";
import * as model from "./model.ts";
import { serviceRoutes } from "./routes.ts";

/**
 * services 模块：systemd 单元的**观察与控制**。
 *
 * 读：单元清单、详情、定时器、启动耗时、日志 —— 全部实时来自 systemctl /
 * journalctl / systemd-analyze，**不落库、无表**。
 *
 * 写：本项目**第一个写操作**。范围决定权限路径：
 * - `user` 范围（`systemctl --user`）由本进程直接执行，**无需 root**；
 * - `system` 范围经**特权助手**（root）转发，本进程绝不提权（见 docs/services.md）。
 *
 * 详见 docs/services.md。
 */

const VERB_LABEL: Record<ServiceVerb, string> = {
  start: "启动",
  stop: "停止",
  restart: "重启",
  reload: "重载配置",
  enable: "设为开机自启",
  disable: "取消开机自启",
  "reset-failed": "重置失败状态",
};

/** 声明为特权动作：这些是 **system 范围** 的实现，一律需要 root（经助手）。 */
const ACTIONS: readonly ActionSpec[] = SERVICE_VERBS.map((verb) => ({
  id: `services.${verb}`,
  requiresRoot: true,
  description: `system 范围：${VERB_LABEL[verb]}某个 systemd 单元`,
}));

export const servicesModule: Module = {
  id: "services",
  title: "服务与单元",
  description: "systemd 单元：状态 / 详情 / 定时器 / 启动耗时 / 日志（含启停）",
  routes: serviceRoutes,
  actions: ACTIONS,
  async summary(): Promise<SummaryItem[]> {
    const [system, user] = await Promise.all([model.listUnits("system"), model.listUnits("user")]);
    const failed = system.counts.failed + user.counts.failed;
    const items: SummaryItem[] = [
      {
        label: "系统单元",
        value: system.counts.total,
        hint: `${system.counts.failed} 失败 · ${system.counts.timers} 定时器`,
      },
      {
        label: "用户单元",
        value: user.counts.total,
        hint: `${user.counts.failed} 失败 · ${user.counts.transient} 瞬态`,
      },
    ];
    if (failed > 0) {
      items.push({ label: "失败单元", value: failed, hint: "需要处理（见「服务与单元」）" });
    }
    return items;
  },
};
