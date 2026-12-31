import { which } from "../../core/exec.ts";

/** packages 模块的后端：Arch 用 pacman，Ubuntu / Debian 用 apt。 */
export type PackageBackend = "pacman" | "apt";

/**
 * 探测当前包管理器后端。
 * 可用环境变量 `SYSMGR_PKG_BACKEND=pacman|apt` 强制指定（测试与特殊部署用）。
 */
export function detectPackageBackend(): PackageBackend {
  const override = process.env.SYSMGR_PKG_BACKEND;
  if (override === "apt" || override === "pacman") return override;
  if (which("pacman")) return "pacman";
  if (which("apt-get") || which("dpkg-query")) return "apt";
  return "pacman";
}
