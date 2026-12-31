import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export interface RunResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  /** 追加/覆盖的环境变量（例如 root 用户级 systemd 需要的 XDG_RUNTIME_DIR）。 */
  env?: Record<string, string>;
}

/**
 * 安全地执行外部程序。
 *
 * 安全要点（见 docs/security.md）：
 * - 参数以**数组**传入，且 `shell: false`，不经过 shell；
 * - 因此不存在命令注入、通配符展开、`$(...)` 替换等风险；
 * - 绝不要改为拼接字符串 + shell。
 */
export function run(
  bin: string,
  args: readonly string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      bin,
      [...args],
      {
        timeout: opts.timeoutMs ?? 15_000,
        maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
        encoding: "utf8",
        shell: false,
        ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
      },
      (error, stdout, stderr) => {
        let code = 0;
        if (error) {
          const raw = (error as { code?: unknown }).code;
          code = typeof raw === "number" ? raw : 1;
        }
        resolve({ ok: !error, code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

/** 在 PATH 中查找可执行文件，避免依赖外部 `which`。 */
export function which(bin: string): string | null {
  const searchPath = process.env.PATH ?? "";
  for (const dir of searchPath.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, bin);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // 继续找下一个目录
    }
  }
  return null;
}

/**
 * 通用命令参数白名单校验：拒绝空串、超长、以 `-` 开头（防止被当作选项）。
 * 用于包名、单元名等各类外部输入。
 */
const SAFE_ARG_RE = /^[a-z0-9@._+~:-]+$/i;

export function isSafeArg(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 255 &&
    !value.startsWith("-") &&
    SAFE_ARG_RE.test(value)
  );
}

/** 包名合法性校验（`isSafeArg` 的语义别名，供 packages 模块使用）。 */
export const isValidPkgName = isSafeArg;

/**
 * systemd 允许的单元类型后缀。
 * 注意 `device`/`mount` 等由内核与 /proc 生成，`network`/`netdev` 属 systemd-networkd。
 */
export const UNIT_SUFFIXES = [
  "service",
  "socket",
  "timer",
  "target",
  "mount",
  "automount",
  "swap",
  "path",
  "slice",
  "scope",
  "device",
  "network",
  "netdev",
] as const;

/**
 * systemd 单元名校验：`isSafeArg` **加上**必须带已知类型后缀。
 *
 * 供 services 模块（含只读详情）与特权助手（写操作）**共用**，确保两边口径一致：
 * 写操作只接受形如 `foo.service` / `a@b.timer` 的名字。
 *
 * 限制说明：systemd 会把设备名里的 `-` 转义成 `\x2d`（如
 * `dev-disk-by\x2ddesignator-esp.device`），反斜杠不在 `isSafeArg` 白名单内，
 * 因此这类**转义名无法被操作**——它们是内核生成的 device 单元，本就不能启停，
 * 属可接受的取舍（见 docs/services.md）。
 */
export function isValidUnitName(value: string): boolean {
  if (!isSafeArg(value)) return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;
  return (UNIT_SUFFIXES as readonly string[]).includes(value.slice(dot + 1));
}
