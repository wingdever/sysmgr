import { readFileSync, statSync } from "node:fs";
import type { Route } from "../../core/types.ts";
import { listDesktopFiles } from "../apps/desktop.ts";
import * as model from "./model.ts";

// desktops 模块的 Controller 路由。命名空间：/api/desktops
// 只读模块：只有 GET（观察是纯读取），没有任何写操作。

/** 原始内容的大小上限（.desktop 文件本就很短，这里只是卫生上限）。 */
const MAX_BYTES = 256 * 1024;

export const desktopRoutes: readonly Route[] = [
  {
    // .desktop 文件的原样清单（含 NoDisplay / 非 Application / 无效条目）+ 包归属 + 归属应用。
    method: "GET",
    path: "/api/desktops",
    handler: async () => ({ body: await model.listDesktops() }),
  },
  {
    // 读取某个已枚举 .desktop 文件的**原始内容**（只读，供"观察"）。
    method: "GET",
    path: "/api/desktops/content",
    handler: (ctx) => {
      const path = (ctx.url.searchParams.get("path") ?? "").trim();
      if (!path) return { status: 400, body: { error: "缺少 path 参数" } };
      // 只允许查看本次枚举到的文件（拒绝任意路径读取）
      if (!listDesktopFiles().includes(path)) {
        return { status: 400, body: { error: "只能查看已枚举的 .desktop 文件" } };
      }
      try {
        const bytes = statSync(path).size;
        if (bytes > MAX_BYTES) return { status: 413, body: { error: `文件过大（${bytes} 字节）` } };
        return { body: { path, bytes, content: readFileSync(path, "utf8") } };
      } catch (error) {
        return { status: 400, body: { error: (error as Error).message } };
      }
    },
  },
];
