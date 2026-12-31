import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hostname } from "node:os";
import { authEnabled, authenticateRequest, isPublicApiPath } from "./auth.ts";
import { config } from "./config.ts";
import type { AppContext } from "./context.ts";
import { coreRoutes } from "./routes.ts";
import { createRouter } from "./router.ts";
import { serveStatic } from "./static.ts";

/** 允许携带请求体的方法。 */
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

/** 请求体上限，防止超大 body 拖垮内存。 */
const MAX_BODY_BYTES = 1_000_000;

/**
 * 装配并启动 HTTP 服务器。
 *
 * - 核心路由 + 各模块路由合并后统一分发（Controller 层）。
 * - 按 (method, path) 分发：写操作由模块以 POST/DELETE 自行声明。
 * - 路径存在但方法不对 → 405 + Allow；路径不存在 → 404。
 * - Host 白名单缓解 DNS rebinding；仅监听回环（见 config）。
 */
export function startServer(ctx: AppContext): void {
  const router = createRouter([...coreRoutes(ctx), ...ctx.registry.routes]);

  const allowedHosts = new Set([
    `127.0.0.1:${config.port}`,
    `localhost:${config.port}`,
    "127.0.0.1",
    "localhost",
    "[::1]",
    `${hostname()}:${config.port}`,
    hostname(),
    ...config.publicHosts,
  ]);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? "";
    if (!allowedHosts.has(host)) {
      sendText(res, 403, "forbidden host");
      return;
    }

    const url = new URL(req.url ?? "/", `http://${host}`);
    const method = req.method ?? "GET";

    let body: unknown;
    if (BODY_METHODS.has(method)) {
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : "请求体解析失败" });
        return;
      }
    }

    // 自托管 Web 鉴权：启用后除公开 API 外都需要 Bearer 令牌或会话 cookie。
    if (authEnabled() && url.pathname.startsWith("/api/") && !isPublicApiPath(url.pathname)) {
      const via = authenticateRequest({
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      });
      if (via === null) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      // cookie 认证的写请求校验同源（SameSite=Strict 之外再加一层）
      if (via === "cookie" && method !== "GET" && method !== "HEAD") {
        const origin = req.headers.origin;
        if (origin) {
          try {
            if (new URL(origin).host !== host) {
              sendJson(res, 403, { error: "origin not allowed" });
              return;
            }
          } catch {
            sendJson(res, 403, { error: "origin not allowed" });
            return;
          }
        }
      }
    }

    const matched = router.resolve(method, url.pathname);
    if (matched) {
      try {
        const result = await matched.route.handler({
          req,
          res,
          url,
          params: matched.params,
          body,
          db: ctx.db,
        });
        if (!res.writableEnded) sendJson(res, result.status ?? 200, result.body);
      } catch (error) {
        sendJson(res, 500, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    // 路径已注册但方法不对
    const allowed = router.allowedMethods(url.pathname);
    if (allowed.length > 0) {
      res.writeHead(405, { allow: allowed.join(", "), "content-type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "not found" });
      return;
    }

    if (method === "GET" && serveStatic(res, url.pathname)) return;

    sendText(res, 404, "not found");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      }
      res.end(error instanceof Error ? error.message : String(error));
    });
  });

  server.listen(config.port, config.host, () => {
    console.log(`${config.app} 已启动: http://${config.host}:${config.port}`);
    const ids = ctx.registry.list().map((mod) => mod.id);
    console.log(`已加载模块: ${ids.length ? ids.join(", ") : "(无)"}`);
    console.log(`数据库: ${config.dbPath}`);
  });
}

/** 读取并解析 JSON 请求体；空体返回 undefined。 */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error("请求体过大");
    chunks.push(buf);
  }
  if (size === 0) return undefined;
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("请求体不是合法 JSON");
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body, null, 2));
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(text);
}
