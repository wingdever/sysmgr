import type { Module } from "../../core/types.ts";
import { resourcesRoutes } from "./routes.ts";

/**
 * resources 模块：资源热点识别 + 推给 CodeBuddy 编写分析文档。
 *
 * - `GET /api/resources/heavy`：按 systemd 单元（或进程名）聚合 CPU/内存/端口/进程数，
 *   以阈值（默认内存 ≥100MB 或瞬时 CPU ≥5%）标记「活跃量较大/占用较多」的应用；
 * - `POST /api/resources/audits`：把热点应用快照派工给 CodeBuddy（默认 codebuddy-manager），
 *   由它识别应用身份、写专门 Markdown 文档（存 `~/.local/share/sysmgr/audits/`）并给出处理建议；
 * - 可选的审批动作提议（如 services.stop）仍由用户签名决定。
 *
 * 详见 docs/server-security.md。
 */
export const resourcesModule: Module = {
  id: "resources",
  title: "资源热点",
  description: "找出活跃量级大/资源占用多的应用，并推给 CodeBuddy 识别、写文档与给处理建议",
  routes: resourcesRoutes,
};
