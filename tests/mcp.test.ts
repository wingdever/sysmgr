import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch, type HttpCall } from "../src/mcp.ts";

function stubCall(): { call: HttpCall; calls: Array<{ method: string; path: string; body: unknown }> } {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const call: HttpCall = async (method, path, body) => {
    calls.push({ method, path, body });
    return { ok: true, status: 200, data: { ok: true, method, path } };
  };
  return { call, calls };
}

test("MCP initialize 与 tools/list", async () => {
  const { call } = stubCall();
  const init = await dispatch({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, call);
  assert.equal((init as { result: { serverInfo: { name: string } } }).result.serverInfo.name, "sysmgr");

  const list = await dispatch({ jsonrpc: "2.0", id: 2, method: "tools/list" }, call);
  const names = (list as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
  for (const expected of [
    "sysmgr_facts",
    "sysmgr_candidates",
    "sysmgr_actions",
    "sysmgr_proposals_list",
    "sysmgr_proposals_get",
    "sysmgr_proposals_submit",
    "sysmgr_proposals_comment",
    "sysmgr_proposals_decide",
    "sysmgr_auto",
  ]) {
    assert.ok(names.includes(expected), expected);
  }
});

test("MCP tools/call 转发到对应 HTTP 路由", async () => {
  const { call, calls } = stubCall();

  await dispatch({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "sysmgr_proposals_get", arguments: { id: 7 } } }, call);
  assert.deepEqual(calls[0], { method: "GET", path: "/api/proposals/7", body: undefined });

  await dispatch(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "sysmgr_proposals_submit", arguments: { action: "services.stop", args: { unit: "nginx.service" } } },
    },
    call,
  );
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[1]?.path, "/api/proposals");
  assert.equal((calls[1]?.body as { action: string }).action, "services.stop");
  assert.equal((calls[1]?.body as { source: string }).source, "mcp");

  await dispatch(
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "sysmgr_candidates", arguments: {} } },
    call,
  );
  assert.deepEqual(calls[2], { method: "GET", path: "/api/proposals/candidates", body: undefined });

  await dispatch(
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "sysmgr_facts", arguments: { kind: "network" } } },
    call,
  );
  const paths = calls.slice(3).map((c) => c.path).sort();
  assert.deepEqual(paths, [
    "/api/network/allowlist",
    "/api/network/firewall",
    "/api/network/listeners",
    "/api/network/nginx",
    "/api/network/traffic",
  ]);
});

test("MCP 未知工具与通知", async () => {
  const { call } = stubCall();
  const unknown = await dispatch(
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "nope", arguments: {} } },
    call,
  );
  assert.match((unknown as { error: { message: string } }).error.message, /未知工具/);
  const notify = await dispatch({ jsonrpc: "2.0", method: "notifications/initialized" }, call);
  assert.equal(notify, null);
});
