import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { securityRoutes } from "./routes.ts";

/**
 * security 模块：服务器侧安全事实（只读）。
 *
 * - sshd 生效配置（`sshd -T`）；
 * - 凭据与私钥文件权限元数据（只报路径、权限、是否存在，不读值）；
 * - SSH 登录失败与最近登录摘要；
 * - 待安装更新（apt）与安全更新计数；
 * - 失败的 systemd 单元、敏感文件名与近 7 天变更（只给元数据）。
 *
 * 只输出客观事实；「是否可疑、优先级、怎么修」归消费这些事实的 agent。
 * 详见 docs/server-security.md。
 */
export const securityModule: Module = {
  id: "security",
  title: "安全",
  description: "sshd 配置、凭据权限、登录摘要、更新与敏感变更（服务器安全事实）",
  routes: securityRoutes,
  async summary() {
    const items = [];
    try {
      const credentials = model.credentialsFacts();
      items.push({
        label: "凭据权限异常",
        value: credentials.issues,
        hint: "组或其他用户可访问",
      });
    } catch {
      // 忽略：单项失败不影响其他概览
    }
    try {
      const updates = await model.updatesFacts();
      if (updates.available) {
        items.push({
          label: "安全更新",
          value: updates.security,
          hint: `共 ${updates.total} 个待更新（apt）`,
        });
      }
    } catch {
      // 同上
    }
    return items;
  },
  actions: [
    { id: "security.sshdEffective", requiresRoot: true, description: "读取 sshd -T 生效配置（只读）" },
    { id: "security.authLog", requiresRoot: true, description: "读取 SSH 登录日志摘要（只读）" },
  ],
};
