import {
  desktopDirs,
  loadInspections,
  toLauncher,
  type DesktopInspection,
  type InspectedDesktop,
} from "../apps/desktop.ts";
import { buildApps, commandKey, resolveOwners } from "../apps/model.ts";
import type { AppLauncher } from "../apps/types.ts";
import type { DesktopFile, DesktopStats, DesktopsResult, DesktopStatus } from "./types.ts";

// ---------------------------------------------------------------------------
// desktop 文件观察（证据层的"原样"视图）。
//
// 与 apps 的关系：apps 会丢弃 NoDisplay / 非 Application / 缺字段的条目；
// 本模块把它们**全部**列出，并解释"为什么没进应用"。唯一纯函数是
// buildDesktops / statusOf / desktopStats（可单测）；其余做实时取证（文件系统 / pacman）。
//
// 归属应用与 apps 页同口径：只用"进菜单"的启动项建应用，再按命令键交叉引用。
// 详见 docs/desktops.md。
// ---------------------------------------------------------------------------

/** 由观察结果归类状态。 */
export function statusOf(info: DesktopInspection): DesktopStatus {
  if (info.usable) return info.noDisplay ? "no-display" : "app";
  if (info.reasonCode === "hidden") return "hidden";
  if (info.reasonCode === "not-application") return "not-application";
  return "invalid";
}

export interface BuildDesktopsInput {
  inspections: readonly InspectedDesktop[];
  /** 全部**可用**启动项（含 NoDisplay），按 path 索引以复用 Exec 解析结果。 */
  launchers: readonly AppLauncher[];
  /** 路径 → 包名。 */
  owners: ReadonlyMap<string, string>;
  /** 命令键 → 归属应用（仅"进菜单"的应用）。 */
  appByKey: ReadonlyMap<string, { id: string; name: string }>;
}

/** 组装观察视图（纯函数）：每个 .desktop 一行，含字段、状态与归属。 */
export function buildDesktops({
  inspections,
  launchers,
  owners,
  appByKey,
}: BuildDesktopsInput): DesktopFile[] {
  const byPath = new Map(launchers.map((launcher) => [launcher.path, launcher]));

  const items: DesktopFile[] = inspections.map(({ path, info }) => {
    const launcher = byPath.get(path);
    const app = launcher
      ? appByKey.get(commandKey(launcher.exec, launcher.args, launcher.path))
      : undefined;
    return {
      path,
      name: info.name,
      icon: info.icon,
      type: info.type,
      execRaw: info.exec,
      exec: launcher?.exec ?? null,
      args: launcher?.args ?? [],
      terminal: info.terminal,
      noDisplay: info.noDisplay,
      hidden: info.hidden,
      categories: info.categories,
      package: owners.get(path) ?? null,
      appId: app?.id ?? null,
      appName: app?.name ?? null,
      status: statusOf(info),
      reason: info.reason,
    };
  });

  items.sort(
    (a, b) =>
      (a.name ?? a.path).localeCompare(b.name ?? b.path, "zh-Hans-CN", { numeric: true }) ||
      a.path.localeCompare(b.path),
  );
  return items;
}

export function desktopStats(items: readonly DesktopFile[]): DesktopStats {
  const count = (status: DesktopStatus) => items.filter((d) => d.status === status).length;
  return {
    total: items.length,
    apps: count("app"),
    noDisplay: count("no-display"),
    hidden: count("hidden"),
    notApplication: count("not-application"),
    invalid: count("invalid"),
    unmanaged: items.filter((d) => d.package === null).length,
    orphan: items.filter((d) => d.appId === null).length,
  };
}

/** 实时组装：读全部 .desktop（不落库）+ pacman 包归属 + 与 apps 的交叉引用。 */
export async function listDesktops(): Promise<DesktopsResult> {
  const inspections = loadInspections();
  const launchers: AppLauncher[] = [];
  for (const item of inspections) {
    const launcher = toLauncher(item.path, item.info);
    if (launcher) launchers.push(launcher);
  }

  const owners = await resolveOwners(inspections.map((item) => item.path));
  for (const launcher of launchers) launcher.package = owners.get(launcher.path) ?? null;

  // 归属应用：与「应用」页口径一致——只用**进菜单**的启动项建应用
  const visible = launchers.filter((launcher) => !launcher.noDisplay);
  const apps = buildApps({
    launchers: visible,
    registry: [],
    projects: [],
    owners,
    assignments: new Map(),
  });
  const appByKey = new Map<string, { id: string; name: string }>();
  for (const app of apps) {
    for (const launcher of app.launchers) {
      appByKey.set(commandKey(launcher.exec, launcher.args, launcher.path), {
        id: app.id,
        name: app.name,
      });
    }
  }

  const items = buildDesktops({ inspections, launchers, owners, appByKey });
  return { total: items.length, stats: desktopStats(items), desktopDirs: desktopDirs(), items };
}
