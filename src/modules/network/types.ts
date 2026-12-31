/** network 模块的领域类型。 */

export type AllowKind = "listener" | "login" | "admin_source";

export const ALLOW_KINDS: readonly AllowKind[] = ["listener", "login", "admin_source"];

/** 放行登记（exposure_allow 表的一行）。 */
export interface AllowEntry {
  id: number;
  kind: AllowKind;
  target: string;
  purpose: string;
  createdAt: number;
  updatedAt: number;
}

export interface AllowInput {
  kind: AllowKind;
  target: string;
  purpose?: string;
}

export interface ListenerProcess {
  name: string;
  pid: number;
  fd: number;
  user?: string;
}

/** 一条监听事实（带暴露面判定与放行对照）。 */
export interface ListenerFact {
  protocol: string;
  address: string;
  port: number;
  scope: "loopback" | "any" | "other";
  /** 是否暴露在回环之外（公网 / 局域网）。 */
  exposed: boolean;
  /** 公网监听且命中 listener 放行登记。 */
  allowlisted: boolean;
  /** 放行登记的目标写法：`tcp/8080`。 */
  target: string;
  processes: ListenerProcess[];
}

export interface UfwFacts {
  source: "helper" | "file" | "none";
  status: "active" | "inactive" | "unknown";
  logging: string | null;
  defaults: string | null;
  rules: string[];
  note?: string;
}

export interface NftFacts {
  source: "helper" | "none";
  available: boolean;
  text: string | null;
  note?: string;
}

export interface FirewallFacts {
  ufw: UfwFacts;
  nft: NftFacts;
}

export interface NginxSiteFacts {
  file: string;
  listen: string[];
  serverName: string[];
  proxyPass: string[];
  sslCertificates: string[];
}

export interface CertFacts {
  path: string;
  notAfter: string | null;
  daysLeft: number | null;
  error?: string;
}

export interface NginxFacts {
  sites: NginxSiteFacts[];
  certs: CertFacts[];
  notes: string[];
}

export interface InterfaceCounter {
  name: string;
  rxBytes: number;
  txBytes: number;
  rxPackets: number;
  txPackets: number;
}

export interface InterfaceTraffic extends InterfaceCounter {
  rxRateBps: number;
  txRateBps: number;
  operstate: string;
}

export interface TrafficConnection {
  protocol: string;
  state: string;
  local: string;
  peer: string;
  process: string | null;
  pid: number | null;
  rxBytes: number | null;
  txBytes: number | null;
}

export interface TrafficFacts {
  sampledAt: number;
  intervalMs: number | null;
  interfaces: InterfaceTraffic[];
  connections: TrafficConnection[];
  notes: string[];
}
