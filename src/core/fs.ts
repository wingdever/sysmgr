import { statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// ---------------------------------------------------------------------------
// 目录浏览（core 级只读能力）
//
// 用途：给"选择路径"这类界面（如 projects 的导入）提供后端目录树。
// 为什么不给浏览器用原生目录选择器？因为浏览器出于隐私，**不会**把所选目录的
// 绝对路径交给页面（`webkitdirectory` / `showDirectoryPicker` 都拿不到）。
// sysmgr 跑在本机，直接在后端列目录才能拿到真实绝对路径。
//
// 安全：仅**列目录**（不读文件内容）；Host 白名单 + 仅回环由 core/server 统一保证。
// ---------------------------------------------------------------------------

export interface DirEntry {
  name: string;
  path: string;
  hidden: boolean;
}

export interface DirListing {
  /** 当前目录的绝对路径。 */
  path: string;
  /** 当前目录名（根目录时为 "/"）。 */
  name: string;
  /** 上级目录；已在根目录时为 null。 */
  parent: string | null;
  /** 当前用户主目录。 */
  home: string;
  /** 存在的常用快捷入口（不存在的会被过滤）。 */
  shortcuts: Array<{ label: string; path: string }>;
  /** 子目录（已排序；不含文件）。 */
  entries: DirEntry[];
  truncated: boolean;
}

const LIMIT = 2000;

/** 目录相关错误：`code` 为 errno，供路由层决定 HTTP 状态码。 */
export class FsError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function friendly(error: unknown, target: string): FsError {
  const code = (error as NodeJS.ErrnoException)?.code ?? "EUNKNOWN";
  if (code === "ENOENT") return new FsError(code, `目录不存在：${target}`);
  if (code === "EACCES" || code === "EPERM") return new FsError(code, `没有权限读取：${target}`);
  if (code === "ENOTDIR") return new FsError(code, `不是目录：${target}`);
  return new FsError(code, `无法读取目录 ${target}：${(error as Error).message}`);
}

function existingDirectories(candidates: Array<{ label: string; path: string }>) {
  return candidates.filter((c) => {
    try {
      return statSync(c.path).isDirectory();
    } catch {
      return false;
    }
  });
}

/** 列出某目录下的子目录。`input` 省略时从主目录开始。 */
export async function listDirectories(
  input?: string | null,
  options: { showHidden?: boolean } = {},
): Promise<DirListing> {
  const home = homedir();
  const target = resolve(input && input.trim() ? input.trim() : home);

  let dirents;
  try {
    dirents = await readdir(target, { withFileTypes: true });
  } catch (error) {
    throw friendly(error, target);
  }

  const entries: DirEntry[] = [];
  for (const dirent of dirents) {
    const hidden = dirent.name.startsWith(".");
    if (hidden && !options.showHidden) continue;

    let isDir = dirent.isDirectory();
    if (dirent.isSymbolicLink()) {
      // 符号链接：跟随一步，确认指向目录
      try {
        isDir = (await stat(join(target, dirent.name))).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;

    entries.push({ name: dirent.name, path: join(target, dirent.name), hidden });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true }));

  const parent = dirname(target);
  return {
    path: target,
    name: basename(target) || target,
    parent: parent === target ? null : parent,
    home,
    shortcuts: existingDirectories([
      { label: "主目录", path: home },
      { label: "Projects", path: join(home, "Projects") },
      { label: "Software", path: join(home, "Software") },
      { label: "下载", path: join(home, "Downloads") },
      { label: "文档", path: join(home, "Documents") },
      { label: "根目录", path: "/" },
    ]),
    entries: entries.length > LIMIT ? entries.slice(0, LIMIT) : entries,
    truncated: entries.length > LIMIT,
  };
}
