import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addressScope,
  parseProcesses,
  parseSsOutput,
  splitAddress,
} from "../src/modules/ports/model.ts";

test("splitAddress 处理 IPv4 / 通配 / IPv6 / 带 zone", () => {
  assert.deepEqual(splitAddress("127.0.0.1:8765"), { address: "127.0.0.1", port: 8765 });
  assert.deepEqual(splitAddress("*:546"), { address: "*", port: 546 });
  assert.deepEqual(splitAddress("[::]:22"), { address: "[::]", port: 22 });
  assert.deepEqual(splitAddress("[fe80::a226:141d:3f5d:b917%wlan0]:58750"), {
    address: "[fe80::a226:141d:3f5d:b917%wlan0]",
    port: 58750,
  });
  assert.deepEqual(splitAddress("Local"), { address: "Local", port: null });
});

test("addressScope 判定回环 / 通配 / 其他", () => {
  assert.equal(addressScope("127.0.0.1"), "loopback");
  assert.equal(addressScope("[::1]"), "loopback");
  assert.equal(addressScope("0.0.0.0"), "any");
  assert.equal(addressScope("*"), "any");
  assert.equal(addressScope("[::]"), "any");
  assert.equal(addressScope("192.168.31.67"), "other");
  assert.equal(addressScope("239.255.255.250"), "other");
});

test("parseProcesses 解析 users:(...) 字段（含多进程）", () => {
  const one = parseProcesses('users:(("python3",pid=78960,fd=11))');
  assert.deepEqual(one, [{ name: "python3", pid: 78960, fd: 11 }]);

  const many = parseProcesses('users:(("qq",pid=15010,fd=101),("qq",pid=15010,fd=160))');
  assert.equal(many.length, 2);
  assert.equal(many[1]?.fd, 160);

  assert.deepEqual(parseProcesses(""), []);
});

test("parseSsOutput 解析真实样例并跳过无进程/表头行", () => {
  const stdout = [
    "tcp LISTEN 0      5      127.0.0.1:8765  0.0.0.0:* users:((\"python3\",pid=947514,fd=3))",
    "tcp LISTEN 0      200    127.0.0.1:5432  0.0.0.0:*",
    "tcp LISTEN 0      4096     0.0.0.0:8091  0.0.0.0:* users:((\"darkhttpd\",pid=404303,fd=14))",
    "udp UNCONN 0      0            *:546       *:*",
    "Netid State  Recv-Q Send-Q  Local Address:Port Peer Address:PortProcess",
  ].join("\n");

  const entries = parseSsOutput(stdout);
  assert.equal(entries.length, 4); // 表头行被跳过

  const http = entries.find((e) => e.port === 8765);
  assert.equal(http?.protocol, "tcp");
  assert.equal(http?.scope, "loopback");
  assert.equal(http?.processes[0]?.name, "python3");

  const pg = entries.find((e) => e.port === 5432);
  assert.deepEqual(pg?.processes, []);

  const exposed = entries.find((e) => e.port === 8091);
  assert.equal(exposed?.scope, "any");

  const dhcp = entries.find((e) => e.port === 546);
  assert.equal(dhcp?.protocol, "udp");
});
