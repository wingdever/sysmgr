import { readdirSync } from "node:fs";
import { join } from "node:path";

/** 受管凭据 / 密钥路径（security 事实与助手收紧权限动作共用同一份白名单）。 */
export interface CredTarget {
  path: string;
  label: string;
  kind: "file" | "dir";
}

export function credentialTargets(home: string): CredTarget[] {
  const targets: CredTarget[] = [
    { path: join(home, "Projects/agent/user/providers.json"), label: "agent providers.json", kind: "file" },
    { path: join(home, "Projects/agent/user/remote/host_key"), label: "agent 主机私钥", kind: "file" },
    { path: join(home, "Projects/agent/user/remote/authorized_keys"), label: "已授权设备公钥表", kind: "file" },
    { path: join(home, "Projects/agent/data"), label: "agent 数据目录", kind: "dir" },
    { path: join(home, "Projects/codebuddy-service/data/service-token"), label: "codebuddy-service 令牌", kind: "file" },
    { path: join(home, "Projects/codebuddy-service/data"), label: "codebuddy-service 数据目录", kind: "dir" },
    {
      path: join(home, ".local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info"),
      label: "CodeBuddy CLI 登录态",
      kind: "file",
    },
    { path: join(home, ".ssh"), label: "~/.ssh 目录", kind: "dir" },
    { path: join(home, ".ssh/authorized_keys"), label: "~/.ssh/authorized_keys", kind: "file" },
    { path: join(home, ".ssh/config"), label: "~/.ssh/config", kind: "file" },
  ];
  try {
    for (const name of readdirSync("/etc/nginx/ssl")) {
      if (/\.(key|pem)$/i.test(name)) {
        targets.push({ path: join("/etc/nginx/ssl", name), label: `nginx 密钥 ${name}`, kind: "file" });
      }
    }
  } catch {
    // /etc/nginx/ssl 不存在或不可读：忽略
  }
  return targets;
}
