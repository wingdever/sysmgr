import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)); // .../src/core
const dataHome = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");

/** 全部运行期配置集中在此，便于测试与部署覆盖。 */
export const config = {
  /** 应用标识（用于日志、服务名、socket 名）。 */
  app: "sysmgr",
  /** 监听地址：默认仅本机回环，绝不默认对外暴露。 */
  host: process.env.SYSMGR_HOST ?? "127.0.0.1",
  /** 监听端口。 */
  port: Number(process.env.SYSMGR_PORT ?? 5180),
  /** pacman 可执行文件路径（Arch 上的 packages 后端）。 */
  pacman: process.env.SYSMGR_PACMAN ?? "/usr/bin/pacman",
  /** apt 后端可执行文件（Ubuntu / Debian 上的 packages 与 security 模块使用）。 */
  dpkgQuery: process.env.SYSMGR_DPKG_QUERY ?? "/usr/bin/dpkg-query",
  aptCache: process.env.SYSMGR_APT_CACHE ?? "/usr/bin/apt-cache",
  apt: process.env.SYSMGR_APT ?? "/usr/bin/apt",
  aptGet: process.env.SYSMGR_APT_GET ?? "/usr/bin/apt-get",
  /** 项目根目录。 */
  projectRoot: resolve(here, "..", ".."),
  /** 前端静态资源目录（View 层）。 */
  webRoot: resolve(here, "..", "..", "web"),
  /** SQLite 数据库路径（默认放在 XDG 数据目录，避免污染项目目录）。 */
  dbPath: process.env.SYSMGR_DB ?? join(dataHome, "sysmgr", "sysmgr.db"),
  /** 迁移 SQL 目录。 */
  migrationsDir: resolve(here, "migrations"),

  /** systemctl 路径（services 模块与特权助手共用）。 */
  systemctl: process.env.SYSMGR_SYSTEMCTL ?? "/usr/bin/systemctl",
  /** journalctl 路径（services 模块读取日志）。 */
  journalctl: process.env.SYSMGR_JOURNALCTL ?? "/usr/bin/journalctl",
  /** systemd-analyze 路径（services 模块读取启动耗时）。 */
  analyze: process.env.SYSMGR_ANALYZE ?? "/usr/bin/systemd-analyze",

  /** 网络与安全事实采集用到的本机工具（network / security 模块与特权助手共用）。 */
  ss: process.env.SYSMGR_SS ?? "/usr/bin/ss",
  nft: process.env.SYSMGR_NFT ?? "/usr/sbin/nft",
  ufw: process.env.SYSMGR_UFW ?? "/usr/sbin/ufw",
  sshd: process.env.SYSMGR_SSHD ?? "/usr/sbin/sshd",
  openssl: process.env.SYSMGR_OPENSSL ?? "/usr/bin/openssl",
  iptables: process.env.SYSMGR_IPTABLES ?? "/usr/sbin/iptables",
  ip6tables: process.env.SYSMGR_IP6TABLES ?? "/usr/sbin/ip6tables",
  chmod: process.env.SYSMGR_CHMOD ?? "/usr/bin/chmod",

  /**
   * 被管理主机的主用户家目录（特权助手以 root 运行时用它定位凭据白名单与设备公钥表）。
   * 助手单元里通过 SYSMGR_OWNER_HOME 指向真实用户的家目录。
   */
  ownerHome: process.env.SYSMGR_OWNER_HOME ?? homedir(),
  /** 设备授权公钥表（agent 的 remote/authorized_keys）。 */
  authorizedKeys:
    process.env.SYSMGR_AUTHORIZED_KEYS ??
    join(process.env.SYSMGR_OWNER_HOME ?? homedir(), "Projects/agent/user/remote/authorized_keys"),
  /** 已使用批准签名的单次记录（root 所有，仅助手读写）。 */
  approvalLedger: process.env.SYSMGR_APPROVAL_LEDGER ?? "/var/lib/sysmgr/approvals-used.log",
  /** 外部执行者（CodeBuddy）的 codebuddy-service 地址与令牌文件（用于移交已批准提议）。 */
  codebuddyUrl: process.env.SYSMGR_CODEBUDDY_URL ?? "http://127.0.0.1:18870",
  codebuddyTokenFile:
    process.env.SYSMGR_CODEBUDDY_TOKEN_FILE ??
    join(process.env.SYSMGR_OWNER_HOME ?? homedir(), "Projects/codebuddy-service/data/service-token"),
  /** 移交目标实例（默认 codebuddy-manager：workspace_id 4 / instance 1）。 */
  executorWorkspaceId: Number(process.env.SYSMGR_EXECUTOR_WORKSPACE_ID ?? 4),
  executorInstance: Number(process.env.SYSMGR_EXECUTOR_INSTANCE ?? 1),
  /** 批准后到移交执行者之间的缓冲期（秒），期间可撤销批准；0 表示立即移交。 */
  approvalGraceSec: Number(process.env.SYSMGR_APPROVAL_GRACE_SEC ?? 60),

  /** 流量历史采样间隔（秒）与保留时长（小时）。 */
  trafficSampleSec: Number(process.env.SYSMGR_TRAFFIC_SAMPLE_SEC ?? 15),
  trafficRetentionHours: Number(process.env.SYSMGR_TRAFFIC_RETENTION_HOURS ?? 168),
  /**
   * 抓包输出目录（pcap / 元数据 / pid / policy.json），与助手共用同一路径。
   * 放在 /var/lib/sysmgr 下而非用户家目录隐藏目录：Ubuntu 的 tcpdump AppArmor 配置
   * 明确拒绝写 @{HOME}/.*（含 ~/.local），会 Permission denied。
   */
  captureDir: process.env.SYSMGR_CAPTURE_DIR ?? "/var/lib/sysmgr/captures",
  tcpdump: process.env.SYSMGR_TCPDUMP ?? "/usr/bin/tcpdump",
  timeoutBin: process.env.SYSMGR_TIMEOUT ?? "/usr/bin/timeout",

  /** 自托管 Web 页面鉴权：启用开关、令牌（环境变量或文件）、对外访问时的额外允许 Host。 */
  authEnabled: process.env.SYSMGR_AUTH_ENABLED === "1",
  authTokenEnv: process.env.SYSMGR_AUTH_TOKEN ?? "",
  authTokenFile:
    process.env.SYSMGR_AUTH_TOKEN_FILE ??
    join(process.env.SYSMGR_OWNER_HOME ?? homedir(), ".local/share/sysmgr/web-token"),
  publicHosts: (process.env.SYSMGR_PUBLIC_HOSTS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean),

  /** 内存历史采样间隔（秒）与保留小时。 */
  memorySampleSec: Number(process.env.SYSMGR_MEMORY_SAMPLE_SEC ?? 15),
  memoryRetentionHours: Number(process.env.SYSMGR_MEMORY_RETENTION_HOURS ?? 168),

  /** 资源热点：判定「占用较多/活跃量大」的默认阈值；审计文档目录与目标 CodeBuddy 实例。 */
  heavyMemMb: Number(process.env.SYSMGR_HEAVY_MEM_MB ?? 100),
  heavyCpuPct: Number(process.env.SYSMGR_HEAVY_CPU_PCT ?? 5),
  auditDir:
    process.env.SYSMGR_AUDIT_DIR ??
    join(process.env.SYSMGR_OWNER_HOME ?? homedir(), ".local/share/sysmgr/audits"),
  auditWorkspaceId: Number(process.env.SYSMGR_AUDIT_WORKSPACE_ID ?? 4),
  auditInstance: Number(process.env.SYSMGR_AUDIT_INSTANCE ?? 1),

  /** 文件系统变更监控：扫描间隔（秒）、单根最大深度与条目数、哈希上限、变更保留小时。 */
  filewatchScanSec: Number(process.env.SYSMGR_FILEWATCH_SCAN_SEC ?? 60),
  filewatchMaxDepth: Number(process.env.SYSMGR_FILEWATCH_MAX_DEPTH ?? 6),
  filewatchMaxEntries: Number(process.env.SYSMGR_FILEWATCH_MAX_ENTRIES ?? 5000),
  filewatchHashMaxBytes: Number(process.env.SYSMGR_FILEWATCH_HASH_MAX_BYTES ?? 262144),
  filewatchRetentionHours: Number(process.env.SYSMGR_FILEWATCH_RETENTION_HOURS ?? 720),

  /**
   * 特权助手（root）监听的 unix socket 路径。
   * 系统级写操作经此转发；未安装助手时该路径不存在（见 docs/services.md）。
   */
  agentSocket: process.env.SYSMGR_AGENT_SOCKET ?? "/run/sysmgr/agent.sock",
} as const;
