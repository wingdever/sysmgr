import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { memoryRoutes } from "./routes.ts";

/**
 * memory 模块：内存检查页。
 *
 * - `/proc/meminfo` 实时细分（总量/可用/已用/缓存/Slab/页表/内核栈/Dirty/Commit/Swap/HugePages）；
 * - `/proc/pressure/memory` 的 PSI 内存压力（some/full 的 avg10/60/300）；
 * - Top 进程（按 RSS 排序，复用 processes 模块的 /proc 解析）；
 * - 历史采样（每 15 秒写 memory_sample，保留 7 天）与压力事件识别。
 *
 * 详见 docs/server-security.md。
 */
export const memoryModule: Module = {
  id: "memory",
  title: "内存",
  description: "内存检查：meminfo 细分、PSI 压力、Swap、Top 进程与历史曲线",
  routes: memoryRoutes,
  summary() {
    const facts = model.readMemoryFactsBase();
    const items = [
      {
        label: "内存使用率",
        value: `${facts.usedPercent.toFixed(1)}%`,
        hint: `可用 ${(facts.availableBytes / 1024 ** 3).toFixed(2)} GiB / 共 ${(facts.totalBytes / 1024 ** 3).toFixed(2)} GiB`,
      },
    ];
    if (facts.swapTotalBytes > 0) {
      items.push({
        label: "Swap 使用率",
        value: `${facts.swapUsedPercent.toFixed(1)}%`,
        hint: `已用 ${(facts.swapUsedBytes / 1024 ** 3).toFixed(2)} GiB / 共 ${(facts.swapTotalBytes / 1024 ** 3).toFixed(2)} GiB`,
      });
    }
    if (facts.psi) {
      items.push({
        label: "内存压力 PSI some",
        value: `${facts.psi.some.avg10.toFixed(2)} / ${facts.psi.some.avg60.toFixed(2)}`,
        hint: "avg10 / avg60（%）",
      });
    }
    return Promise.resolve(items);
  },
};
