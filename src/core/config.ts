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
  /** pacman 可执行文件路径（由 packages 模块使用）。 */
  pacman: process.env.SYSMGR_PACMAN ?? "/usr/bin/pacman",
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

  /**
   * 特权助手（root）监听的 unix socket 路径。
   * 系统级写操作经此转发；未安装助手时该路径不存在（见 docs/services.md）。
   */
  agentSocket: process.env.SYSMGR_AGENT_SOCKET ?? "/run/sysmgr/agent.sock",
} as const;
