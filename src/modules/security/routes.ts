import type { Route } from "../../core/types.ts";
import * as model from "./model.ts";

/** security 模块的 Controller 路由。命名空间：/api/security/ */

export const securityRoutes: readonly Route[] = [
  {
    method: "GET",
    path: "/api/security/sshd",
    handler: async () => ({ body: await model.sshdFacts() }),
  },
  {
    method: "GET",
    path: "/api/security/credentials",
    handler: () => ({ body: model.credentialsFacts() }),
  },
  {
    method: "GET",
    path: "/api/security/logins",
    handler: async () => ({ body: await model.loginsFacts() }),
  },
  {
    method: "GET",
    path: "/api/security/updates",
    handler: async () => ({ body: await model.updatesFacts() }),
  },
  {
    method: "GET",
    path: "/api/security/services",
    handler: async () => ({ body: await model.servicesFacts() }),
  },
  {
    method: "GET",
    path: "/api/security/sensitive",
    handler: async () => ({ body: await model.sensitiveFacts() }),
  },
  {
    // 一次取全部安全事实（供 CLI / codebuddy 单次调用）
    method: "GET",
    path: "/api/security/facts",
    handler: async () => {
      const [sshd, credentials, logins, updates, services, sensitive] = await Promise.all([
        model.sshdFacts(),
        Promise.resolve(model.credentialsFacts()),
        model.loginsFacts(),
        model.updatesFacts(),
        model.servicesFacts(),
        model.sensitiveFacts(),
      ]);
      return { body: { sshd, credentials, logins, updates, services, sensitive } };
    },
  },
];
