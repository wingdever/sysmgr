import type { Module } from "../../core/types.ts";
import * as model from "./model.ts";
import { networkRoutes } from "./routes.ts";
import { countAllow } from "./store.ts";

/**
 * network 模块：服务器侧网络暴露面事实（只读）与放行登记（用户知识）。
 *
 * - 监听与暴露面：区分回环 / 公网监听，并与 listener 放行登记对账；
 * - 防火墙：nft / ufw 的状态与规则摘要（经特权助手只读取证；未装助手时降级）；
 * - nginx：站点、反代目标与 TLS 证书到期时间；
 * - 放行登记：哪些公网监听、登录方式、管理来源是有意放行的（SQLite）。
 *
 * 详见 docs/server-security.md。
 */
export const networkModule: Module = {
  id: "network",
  title: "网络",
  description: "监听暴露面、防火墙、nginx/TLS 与放行登记（服务器安全事实）",
  routes: networkRoutes,
  async summary(db) {
    try {
      const listeners = await model.listListeners(db);
      return [
        { label: "公网监听", value: listeners.exposed, hint: "非回环绑定" },
        {
          label: "未放行公网监听",
          value: listeners.unlisted.length,
          hint: "不在 listener 放行登记",
        },
        { label: "放行登记", value: countAllow(db) },
      ];
    } catch {
      return [];
    }
  },
  actions: [
    { id: "network.ssListening", requiresRoot: true, description: "读取带完整进程归属的监听套接字（只读）" },
    { id: "network.ssTraffic", requiresRoot: true, description: "读取连接与套接字字节统计（只读）" },
    { id: "network.startCapture", requiresRoot: true, description: "在抓包策略允许范围内按规则抓取流量存为 pcap（自动白名单）" },
    { id: "network.stopCapture", requiresRoot: true, description: "停止正在进行的抓包（自动白名单）" },
    { id: "network.setCapturePolicy", requiresRoot: true, description: "修改抓包策略（高风险，需设备批准签名）" },
    { id: "network.ufwStatus", requiresRoot: true, description: "读取 ufw 状态与规则（只读）" },
    { id: "network.nftRuleset", requiresRoot: true, description: "读取 nft 规则集（只读）" },
  ],
};
