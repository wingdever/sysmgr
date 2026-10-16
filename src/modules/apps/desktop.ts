import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { which } from "../../core/exec.ts";
import type { AppLauncher } from "./types.ts";

// ---------------------------------------------------------------------------
// 证据层：枚举 .desktop 启动项并解析 Exec（纯函数，可单测，不落库）。
//
// "有界面"的 GUI 判据 = 存在 .desktop 条目（freedesktop 事实标准）。
// Web/服务型界面由"有监听端口的项目"承担，见 model.ts。
// 详见 docs/apps.md §4–5。
// ---------------------------------------------------------------------------

/** desktop 条目的搜索目录（按 XDG；用户级在前，可覆盖系统级）。 */
export function desktopDirs(): string[] {
  const dataHome = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  const dataDirs = (process.env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share")
    .split(":")
    .filter(Boolean);
  const dirs = [join(dataHome, "applications"), ...dataDirs.map((d) => join(d, "applications"))];
  return [...new Set(dirs)];
}

/** 递归深度上限：`applications/` 下再深通常也只是分类子目录。 */
const MAX_DEPTH = 3;

/**
 * 列出全部 `.desktop` 文件。
 * 以"相对 applications 目录的路径"为键去重——同名条目**用户级覆盖系统级**。
 */
export function listDesktopFiles(dirs: readonly string[] = desktopDirs()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const walk = (dir: string, prefix: string, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // 目录不存在 / 无权限：跳过
    }
    for (const dirent of dirents) {
      const rel = prefix ? `${prefix}/${dirent.name}` : dirent.name;
      const full = join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(full, rel, depth + 1);
        continue;
      }
      if (!dirent.isFile() || !dirent.name.endsWith(".desktop")) continue;
      if (seen.has(rel)) continue; // 已被更高优先级的目录覆盖
      seen.add(rel);
      out.push(full);
    }
  };

  for (const dir of dirs) walk(dir, "", 0);
  return out;
}

/** 解析 `[Desktop Entry]` 组的键值（含 `Name[zh_CN]` 这类本地化键）。 */
export function parseDesktopEntryGroup(text: string): Record<string, string> | null {
  const map: Record<string, string> = {};
  let inGroup = false;
  let found = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      inGroup = line === "[Desktop Entry]";
      if (inGroup) found = true;
      continue;
    }
    if (!inGroup) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    map[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return found ? map : null;
}

function isTrue(value: string | undefined): boolean {
  return (value ?? "").toLowerCase() === "true";
}

/** 取本地化值：优先 `Key[lang_REGION]` / `Key[lang]`，退回 `Key`。 */
export function pickLocalized(
  map: Record<string, string>,
  base: string,
  locale?: string,
): string | null {
  if (locale) {
    const [lang, region] = locale.split(".")[0]?.split("_") ?? [];
    if (lang && region && map[`${base}[${lang}_${region}]`] !== undefined) {
      return map[`${base}[${lang}_${region}]`] as string;
    }
    if (lang && map[`${base}[${lang}]`] !== undefined) return map[`${base}[${lang}]`] as string;
  }
  return map[base] ?? null;
}

export interface ParsedDesktop {
  name: string;
  icon: string | null;
  exec: string;
  terminal: boolean;
  noDisplay: boolean;
  categories: string[];
}

/** 无法被采纳为启动项的原因**代码**（供观察页归类，避免去比对人类文案）。 */
export type DesktopReasonCode =
  | "no-group" // 没有 [Desktop Entry] 组
  | "not-application" // Type≠Application
  | "hidden" // Hidden=true（声明为"已删除"）
  | "no-exec" // 缺 Exec=
  | "no-name"; // 缺 Name=

const REASON_TEXT: Record<DesktopReasonCode, string> = {
  "no-group": "没有 [Desktop Entry] 组",
  "not-application": "Type 不是 Application",
  hidden: "Hidden=true（声明为已删除）",
  "no-exec": "缺少 Exec=",
  "no-name": "缺少 Name=",
};

/** `blankInspection` 的默认值来源。 */
function blankInspection(reasonCode: DesktopReasonCode): DesktopInspection {
  return {
    usable: false,
    reasonCode,
    reason: REASON_TEXT[reasonCode],
    type: null,
    name: null,
    icon: null,
    exec: "",
    terminal: false,
    noDisplay: false,
    hidden: false,
    categories: [],
  };
}

/**
 * 完整解析一个 .desktop 文件（**不丢弃**任何字段），供"观察"用途：
 * 除了可用字段，还给出**不可用的原因**（`usable=false` 时）。
 */
export interface DesktopInspection {
  /** 能否被当作启动项采纳（等价于 `parseDesktopEntry` 是否返回非 null）。 */
  usable: boolean;
  /** 不可用的原因代码；可用时为 null。 */
  reasonCode: DesktopReasonCode | null;
  /** 原因的人类可读文案；可用时为 null。 */
  reason: string | null;
  type: string | null;
  name: string | null;
  icon: string | null;
  /** 原始 Exec= 行（可能为空串）。 */
  exec: string;
  terminal: boolean;
  noDisplay: boolean;
  hidden: boolean;
  categories: string[];
}

/** 解析一个 .desktop 文件为完整观察结果（含"为什么不能用"）。 */
export function inspectDesktopEntry(text: string, locale?: string): DesktopInspection {
  const map = parseDesktopEntryGroup(text);
  if (!map) return blankInspection("no-group");

  const type = map["Type"] ?? null;
  const exec = map["Exec"] ?? "";
  const name = pickLocalized(map, "Name", locale);
  const info: Omit<DesktopInspection, "usable" | "reasonCode" | "reason"> = {
    type,
    name,
    icon: pickLocalized(map, "Icon", locale),
    exec,
    terminal: isTrue(map["Terminal"]),
    noDisplay: isTrue(map["NoDisplay"]),
    hidden: isTrue(map["Hidden"]),
    categories: (map["Categories"] ?? "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean),
  };

  // 采纳规则与顺序必须与旧 parseDesktopEntry **完全一致**
  const reasonCode: DesktopReasonCode | null =
    type !== "Application"
      ? "not-application"
      : info.hidden
        ? "hidden"
        : !exec.trim()
          ? "no-exec"
          : !name
            ? "no-name"
            : null;

  return {
    ...info,
    usable: reasonCode === null,
    reasonCode,
    reason: reasonCode ? REASON_TEXT[reasonCode] : null,
  };
}

/** 解析一个 desktop 条目；非 Application / Hidden / 缺 Name·Exec 时返回 null。 */
export function parseDesktopEntry(text: string, locale?: string): ParsedDesktop | null {
  const info = inspectDesktopEntry(text, locale);
  if (!info.usable || info.name === null) return null;
  return {
    name: info.name,
    icon: info.icon,
    exec: info.exec,
    terminal: info.terminal,
    noDisplay: info.noDisplay,
    categories: info.categories,
  };
}

/**
 * 把 `Exec=` 行切成参数：处理引号与转义，去掉 `%X` **字段码**。
 * （`%%` 是字面的 `%`。）
 */
export function tokenizeExec(execLine: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;

  for (let i = 0; i < execLine.length; i += 1) {
    const ch = execLine.charAt(i);
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < execLine.length) {
        i += 1;
        cur += execLine.charAt(i);
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "%") {
      if (execLine.charAt(i + 1) === "%") {
        cur += "%";
        i += 1;
      } else {
        i += 1; // 跳过字段码（%U/%F/%i/…）
      }
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else if (ch === "\\" && i + 1 < execLine.length) {
      i += 1;
      cur += execLine.charAt(i);
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

export interface ParsedExec {
  /** 可执行文件的绝对路径；解析不出为 null。 */
  exec: string | null;
  /** `env` 前缀与字段码之后的字面参数。 */
  args: string[];
}

/**
 * 解析 `Exec=` → 可执行路径 + 字面参数。
 * 参数参与"是否同一个应用"的归并（如 wine 的不同目标、Steam 的不同游戏）。
 */
export function parseExec(execLine: string): ParsedExec {
  const tokens = tokenizeExec(execLine);
  let i = 0;

  // `env [-i] [-u NAME] [NAME=VAL …] prog`
  if (tokens[i] === "env") {
    i += 1;
    while (i < tokens.length) {
      const token = tokens[i] as string;
      if (token === "-i" || token === "--ignore-environment") i += 1;
      else if (token === "-u" || token === "--unset") i += 2;
      else if (ENV_ASSIGN_RE.test(token)) i += 1;
      else break;
    }
  }

  const prog = tokens[i];
  if (!prog) return { exec: null, args: [] };
  const exec = prog.includes("/") ? prog : which(prog);
  return { exec, args: tokens.slice(i + 1) };
}

/** 仅取可执行文件路径（`parseExec` 的便捷封装）。 */
export function resolveExec(execLine: string): string | null {
  return parseExec(execLine).exec;
}

/** 系统 locale（取 `LANG`/`LC_*`，去掉编码后缀）。 */
export function systemLocale(): string {
  const raw = process.env.LC_ALL ?? process.env.LC_MESSAGES ?? process.env.LANG ?? "en";
  return raw.split(".")[0] ?? "en";
}

/** 一次 .desktop 文件的观察结果：路径 + 完整解析。 */
export interface InspectedDesktop {
  path: string;
  info: DesktopInspection;
}

/**
 * 枚举并**完整解析**全部 .desktop 文件（含 NoDisplay / 不可用的），供观察页使用。
 * 单个文件读不到不会中断枚举。详见 docs/desktops.md。
 */
export function loadInspections(
  dirs: readonly string[] = desktopDirs(),
  locale: string = systemLocale(),
): InspectedDesktop[] {
  const out: InspectedDesktop[] = [];
  for (const path of listDesktopFiles(dirs)) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      out.push({ path, info: { ...blankInspection("no-group"), reason: "无法读取文件（权限？）" } });
      continue;
    }
    out.push({ path, info: inspectDesktopEntry(text, locale) });
  }
  return out;
}

/** 把一次观察结果变成启动项；不可用时返回 null（package 归属由 model 层批量补全）。 */
export function toLauncher(path: string, info: DesktopInspection): AppLauncher | null {
  if (!info.usable || info.name === null) return null;
  const command = parseExec(info.exec);
  return {
    path,
    name: info.name,
    icon: info.icon,
    categories: info.categories,
    terminal: info.terminal,
    noDisplay: info.noDisplay,
    execRaw: info.exec,
    exec: command.exec,
    args: command.args,
    package: null,
  };
}

/** 枚举并解析全部**可用**的 desktop 启动项（含 NoDisplay）。 */
export function loadLaunchers(
  dirs: readonly string[] = desktopDirs(),
  locale: string = systemLocale(),
): AppLauncher[] {
  const out: AppLauncher[] = [];
  for (const item of loadInspections(dirs, locale)) {
    const launcher = toLauncher(item.path, item.info);
    if (launcher) out.push(launcher);
  }
  return out;
}
