import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";

/**
 * 自托管 Web 页面的访问鉴权（可选启用）：
 * - 启用条件：SYSMGR_AUTH_ENABLED=1、或设置了 SYSMGR_AUTH_TOKEN、或令牌文件已存在；
 * - 令牌：环境变量 SYSMGR_AUTH_TOKEN，或令牌文件（默认 ~/.local/share/sysmgr/web-token，
 *   启用且文件不存在时自动生成 0600）；
 * - 认证方式：浏览器用 POST /api/login 换 HttpOnly 会话 cookie（HMAC 签名，7 天）；
 *   CLI / 服务调用用 Authorization: Bearer <token>；
 * - 默认不启用，保持本机回环无鉴权用法；对外自托管时在服务单元里设 SYSMGR_AUTH_ENABLED=1。
 */

const SESSION_COOKIE = "sysmgr_session";
const SESSION_TTL_SEC = 7 * 24 * 3600;

let cachedToken: string | null | undefined;

export function authEnabled(): boolean {
  return config.authEnabled || Boolean(config.authTokenEnv) || existsSync(config.authTokenFile);
}

/** 当前令牌；启用且需要时自动生成并写入 0600 令牌文件。 */
export function authToken(): string | null {
  if (cachedToken !== undefined) return cachedToken;
  if (config.authTokenEnv) {
    cachedToken = config.authTokenEnv;
    return cachedToken;
  }
  try {
    if (existsSync(config.authTokenFile)) {
      const text = readFileSync(config.authTokenFile, "utf8").trim();
      if (text) {
        cachedToken = text;
        return cachedToken;
      }
    }
  } catch {
    // 继续尝试生成
  }
  if (!authEnabled()) {
    cachedToken = null;
    return null;
  }
  try {
    const token = randomBytes(24).toString("base64url");
    mkdirSync(dirname(config.authTokenFile), { recursive: true, mode: 0o700 });
    writeFileSync(config.authTokenFile, `${token}\n`, { mode: 0o600 });
    cachedToken = token;
    return token;
  } catch {
    cachedToken = null;
    return null;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function signPayload(payload: string, token: string): string {
  return createHmac("sha256", token).update(payload).digest("base64url");
}

export function createSessionValue(token: string, now = Date.now()): string {
  const exp = now + SESSION_TTL_SEC * 1000;
  const payload = `v1.${exp}`;
  return `${payload}.${signPayload(payload, token)}`;
}

export function verifySessionValue(value: string | undefined, token: string, now = Date.now()): boolean {
  if (typeof value !== "string") return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp <= now) return false;
  return safeEqual(parts[2] ?? "", signPayload(`v1.${parts[1]}`, token));
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    try {
      out[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // 忽略坏 cookie
    }
  }
  return out;
}

export function sessionCookieHeader(token: string, secure: boolean, maxAge = SESSION_TTL_SEC): string {
  const value = createSessionValue(token);
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

export function bearerToken(header: string | undefined): string {
  const text = String(header ?? "");
  return text.startsWith("Bearer ") ? text.slice(7).trim() : "";
}

export function checkLoginToken(candidate: string): boolean {
  const token = authToken();
  if (!token) return false;
  return safeEqual(String(candidate ?? "").trim(), token);
}

/** 校验请求是否已认证；返回认证方式或 null。 */
export function authenticateRequest(
  headers: { authorization?: string; cookie?: string },
  now = Date.now(),
): "bearer" | "cookie" | null {
  const token = authToken();
  if (!token) return null;
  const bearer = bearerToken(headers.authorization);
  if (bearer && safeEqual(bearer, token)) return "bearer";
  const cookies = parseCookies(headers.cookie);
  if (verifySessionValue(cookies[SESSION_COOKIE], token, now)) return "cookie";
  return null;
}

/** 哪些 API 路径无需登录即可访问。 */
export function isPublicApiPath(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname === "/api/auth" ||
    pathname === "/api/login" ||
    pathname === "/api/logout"
  );
}

/** 供测试重置缓存令牌。 */
export function resetTokenCache(): void {
  cachedToken = undefined;
}
