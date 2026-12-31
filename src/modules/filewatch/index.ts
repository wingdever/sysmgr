import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { filewatchRoutes } from "./routes.ts";

/**
 * filewatch 模块：文件系统变更时间线。
 *
 * 按固定间隔对监控根目录做元数据快照（路径/类型/大小/mtime/权限/属主，小文件附 SHA-256），
 * 与上次快照差分出 added / removed / modified 事件，按保留期滚动清理；
 * 根目录列表由用户维护（首次使用写入默认预设）。
 *
 * 详见 docs/server-security.md。
 */
export const filewatchModule: Module = {
  id: "filewatch",
  title: "文件变更",
  description: "文件系统时间线：定期快照 + 差分，记录配置/密钥/单元等文件的增删改",
  routes: filewatchRoutes,
  async summary(db) {
    model.ensureRoots(db);
    const changes = model.listChanges(db, { hours: 24, limit: 1000 });
    const roots = model.listRoots(db);
    return [
      { label: "近 24h 文件变更", value: changes.length, hint: "快照差分" },
      { label: "监控根目录", value: roots.length },
    ];
  },
};
