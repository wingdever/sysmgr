import { detectPackageBackend, type PackageBackend } from "./backend.ts";
import * as apt from "./apt.ts";
import * as pacman from "./pacman.ts";
import type { InstalledPackage, PackageInfo, RepoPackage, SizeInfo, UpdateInfo } from "./types.ts";

/**
 * packages 模块的领域入口：按后端（pacman / apt）分派到各自实现。
 * 纯解析函数仍由 pacman.ts 导出（并在此转出，供既有单测使用）。
 */
export { parseKeyValues, parseQOutput, parseSearchOutput, parseUpdateLines } from "./pacman.ts";

export function backend(): PackageBackend {
  return detectPackageBackend();
}

export function listInstalled(): Promise<InstalledPackage[]> {
  return backend() === "apt" ? apt.listInstalled() : pacman.listInstalled();
}

export function search(query: string, limit = 100): Promise<RepoPackage[]> {
  return backend() === "apt" ? apt.search(query, limit) : pacman.search(query, limit);
}

export function info(name: string): Promise<PackageInfo | null> {
  return backend() === "apt" ? apt.info(name) : pacman.info(name);
}

export function checkUpdates(): Promise<{ source: string; updates: UpdateInfo[] }> {
  return backend() === "apt" ? apt.checkUpdates() : pacman.checkUpdates();
}

export function listOrphans(): Promise<string[]> {
  return backend() === "apt" ? apt.listOrphans() : pacman.listOrphans();
}

export function listForeign(): Promise<string[]> {
  return backend() === "apt" ? apt.listForeign() : pacman.listForeign();
}

export function cacheSize(): Promise<SizeInfo> {
  return backend() === "apt" ? apt.cacheSize() : pacman.cacheSize();
}
