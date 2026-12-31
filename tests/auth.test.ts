import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bearerToken,
  createSessionValue,
  clearSessionCookieHeader,
  parseCookies,
  sessionCookieHeader,
  verifySessionValue,
} from "../src/core/auth.ts";

test("会话 cookie：签名有效、过期失效、篡改失效", () => {
  const token = "test-token-abc";
  const now = 1_700_000_000_000;
  const value = createSessionValue(token, now);
  assert.equal(verifySessionValue(value, token, now + 1000), true);
  // 过期（默认 7 天）
  assert.equal(verifySessionValue(value, token, now + 8 * 24 * 3600 * 1000), false);
  // 错误 token
  assert.equal(verifySessionValue(value, "other", now + 1000), false);
  // 篡改
  assert.equal(verifySessionValue(`${value}x`, token, now + 1000), false);
  assert.equal(verifySessionValue(undefined, token, now), false);
});

test("cookie 头解析与生成；Bearer 解析", () => {
  const cookies = parseCookies("a=1; sysmgr_session=abc%2Edef; b=x=y");
  assert.equal(cookies["a"], "1");
  assert.equal(cookies["sysmgr_session"], "abc.def");
  assert.equal(cookies["b"], "x=y");

  const header = sessionCookieHeader("tok", true);
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.match(header, /Secure/);
  assert.match(header, /Max-Age=604800/);
  assert.match(clearSessionCookieHeader(), /Max-Age=0/);

  assert.equal(bearerToken("Bearer secret"), "secret");
  assert.equal(bearerToken("Basic x"), "");
});
