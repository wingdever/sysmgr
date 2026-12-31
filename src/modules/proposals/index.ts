import type { Module } from "../../core/types.ts";
import { proposalRoutes } from "./routes.ts";
import * as store from "./store.ts";

/**
 * proposals 模块：高风险动作提议的存储、多方意见与设备签名决定。
 *
 * - 提议只增不改：要改就提交新提议并标「替代」，旧提议变 superseded；
 * - 意见是附件；决定必须带设备批准签名（见 agent-specs docs/v2/identity/approval.md）；
 * - 决定为 approve 时经特权助手执行，助手侧独立验签并记录单次使用，结果写回提议。
 *
 * 详见 docs/server-security.md。
 */
export const proposalsModule: Module = {
  id: "proposals",
  title: "提议",
  description: "高危动作提议：多方意见、设备签名决定与受控执行",
  routes: proposalRoutes,
  async summary(db) {
    store.expirePending(db, Date.now());
    return [
      {
        label: "待议提议",
        value: store.countProposals(db, "pending"),
        hint: "等待设备签名决定",
      },
      {
        label: "已执行提议",
        value: store.countProposals(db, "executed"),
        hint: `失败 ${store.countProposals(db, "failed")}`,
      },
    ];
  },
  actions: [
    {
      id: "security.tightenPermissions",
      requiresRoot: true,
      description: "收紧凭据/密钥路径权限（自动白名单：只收紧、限白名单路径）",
    },
    {
      id: "network.blockIp",
      requiresRoot: true,
      description: "封禁单个源 IP（自动白名单）",
    },
    {
      id: "network.unblockIp",
      requiresRoot: true,
      description: "解封单个源 IP（自动白名单）",
    },
    {
      id: "apt.update",
      requiresRoot: true,
      description: "刷新软件包索引（自动白名单：apt-get update）",
    },
    {
      id: "apt.upgrade",
      requiresRoot: true,
      description: "升级待更新软件包（高风险，需设备批准签名并由 CodeBuddy 执行）",
    },
  ],
};
