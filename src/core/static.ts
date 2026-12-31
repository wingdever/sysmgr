import { createReadStream, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { config } from "./config.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

/**
 * View 层服务端部分：从 web/ 目录提供静态资源（前端外壳与各模块视图）。
 * 已做路径穿越防护（解析后必须落在 webRoot 之内）。
 * 命中文件返回 true，否则返回 false。
 */
export function serveStatic(res: ServerResponse, urlPath: string): boolean {
  let pathname = decodeURIComponent(urlPath);
  if (pathname === "" || pathname === "/") pathname = "/index.html";

  const target = normalize(join(config.webRoot, pathname));
  if (target !== config.webRoot && !target.startsWith(config.webRoot + sep)) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("forbidden");
    return true;
  }

  let stat;
  try {
    stat = statSync(target);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  res.writeHead(200, {
    "content-type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
    "content-length": stat.size,
    // 静态前端不做强缓存，避免更新后浏览器仍用旧版登录页/脚本
    "cache-control": "no-cache",
  });
  createReadStream(target).pipe(res);
  return true;
}
