/** packages 模块的领域类型。 */

export interface InstalledPackage {
  name: string;
  version: string;
}

export interface RepoPackage {
  repo: string;
  name: string;
  version: string;
  /** 若已安装，为当前已安装版本；否则为 null。 */
  installed: string | null;
  description: string;
}

export interface UpdateInfo {
  name: string;
  current: string;
  next: string;
  /** apt 后端：该更新来自安全仓库（*-security）。 */
  security?: boolean;
}

export interface PackageInfo {
  name: string;
  installed: Record<string, string> | null;
  repo: Record<string, string> | null;
}

export interface SizeInfo {
  bytes: number;
  human: string;
}
