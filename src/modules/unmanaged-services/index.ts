import type { Module, SummaryItem } from "../../core/types.ts";
import * as model from "./model.ts";
import { unmanagedServiceRoutes } from "./routes.ts";

/**
 * unmanaged-services 模块：**未托管服务**——放在 `~/Service` 下、systemd 不管、
 * 也没被 pacman 包托管的常驻服务（数据库 / 推理引擎 / 后台核心这类，
 * 消费者是**别的程序**而不是人）。
 *
 * 与相邻模块的分工（同一条边界的三个格子，判据是"消费者是谁 / 真源在谁手里"）：
 * - `~/Software` 的未托管**软件**（消费者是**人**）→ `unmanaged` 模块；
 * - **`~/Service` 的未托管服务**（消费者是**别的程序**）→ 本模块；
 * - 被 systemd / pacman 管的服务 → `services` / `packages` 模块。
 *
 * 第一原则的落地：**发现实时、只落判断**。
 * 清单每次现扫（`~/Service` 下一层，有界），启动入口 / 运行态 / 监听端口 /
 * 配置 / 依赖清单全部现场推导；库里只有一张稀疏挂靠表，存"用途备注 / 启动方式 /
 * 归属项目"这些推不出来的东西。
 *
 * **只读观察**：本模块不启停服务（因此不声明任何 `requiresRoot` 动作）。
 * 详见 docs/unmanaged-services.md。
 */
export const unmanagedServiceModule: Module = {
  id: "unmanaged-services",
  title: "未托管服务",
  description: "~/Service 下 systemd 不管的常驻服务：怎么启动、在不在跑、听什么端口",
  routes: unmanagedServiceRoutes,

  /** 概览贡献：与模块页用同一个 `inventory(db)`，保证数字一致。 */
  async summary(db): Promise<SummaryItem[]> {
    const { stats } = await model.inventory(db);
    const hints = [`${stats.running} 个运行中`];
    if (stats.pending > 0) hints.push(`${stats.pending} 个待确认`);
    return [{ label: "未托管服务", value: stats.total, hint: hints.join(" · ") }];
  },
};
