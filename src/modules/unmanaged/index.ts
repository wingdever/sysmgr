import type { Module, SummaryItem } from "../../core/types.ts";
import * as model from "./model.ts";
import { unmanagedRoutes } from "./routes.ts";

/**
 * unmanaged 模块：**pacman 之外的软件**——谁在管它、我确认过吗。
 *
 * 边界（与相邻模块的分工）：
 * - pacman 装了什么（含 AUR「外部包」）→ `packages` 模块；
 * - 你自己写的源码 → `projects` 模块；
 * - **pacman 完全不认识的成品**（官方 tarball / 自装 SDK / AppImage）→ 本模块。
 *
 * 第一原则的落地：**发现实时、只落判断**。
 * 候选清单每次现扫（白名单 + 有界，见 scan.ts），路径/版本/可执行/关联全部推导；
 * 库里只有一张稀疏挂靠表，存"留还是待清理、备注、归属项目"这些推不出来的东西。
 *
 * 依赖方向：unmanaged → apps（复用纯函数与 .desktop 枚举）、ports、projects；
 * 与现有的 `desktops → apps` 同向，不成环。本模块不声明任何 `requiresRoot` 动作——
 * 它的写操作只碰自己的 SQLite 与 `project` 表。详见 docs/unmanaged.md。
 */
export const unmanagedModule: Module = {
  id: "unmanaged",
  title: "未托管软件",
  description: "pacman 之外的软件：谁在管、我确认过吗",
  routes: unmanagedRoutes,

  /**
   * 概览贡献。直接复用模块页的 `inventory(db)`，保证**数字与模块页完全一致**
   * （早先 `summary()` 拿不到 db，会把已登记项目的目录也数进来，多出 1 个）。
   */
  async summary(db): Promise<SummaryItem[]> {
    const { items, stats } = await model.inventory(db);
    const source = items.filter(
      (item) => item.kind === "unmanaged" && item.content?.looksLikeSource,
    ).length;
    const hints = [`${stats.pending} 个待你确认`];
    if (source > 0) hints.push(`${source} 个疑似你自己的源码`);
    return [{ label: "未托管软件", value: stats.unmanaged, hint: hints.join(" · ") }];
  },
};
