import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import * as model from "../src/modules/network/model.ts";
import * as store from "../src/modules/network/store.ts";
import * as captures from "../src/modules/network/captures.ts";
import * as policyMod from "../src/modules/network/capture-policy.ts";
import * as trafficStore from "../src/modules/network/traffic-store.ts";
import type { PortEntry } from "../src/modules/ports/types.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

test("parseUfwStatus：active 状态、默认策略与规则", () => {
  const out = model.parseUfwStatus(
    [
      "Status: active",
      "Logging: on (low)",
      "Default: deny (incoming), allow (outgoing), disabled (routed)",
      "New profiles: skip",
      "",
      "To                         Action      From",
      "--                         ------      ----",
      "22/tcp                     ALLOW IN    Anywhere",
      "8443/tcp                   ALLOW IN    Anywhere",
      "",
    ].join("\n"),
  );
  assert.equal(out.source, "helper");
  assert.equal(out.status, "active");
  assert.equal(out.logging, "on (low)");
  assert.equal(out.defaults, "deny (incoming), allow (outgoing), disabled (routed)");
  assert.deepEqual(out.rules, ["22/tcp ALLOW IN Anywhere", "8443/tcp ALLOW IN Anywhere"]);
});

test("parseUfwStatus：inactive", () => {
  const out = model.parseUfwStatus("Status: inactive\n");
  assert.equal(out.status, "inactive");
  assert.deepEqual(out.rules, []);
});

test("parseUfwConf：ENABLED=yes / no", () => {
  assert.equal(model.parseUfwConf('ENABLED="yes"\n'), "active");
  assert.equal(model.parseUfwConf("ENABLED=no\n"), "inactive");
  assert.equal(model.parseUfwConf(""), "unknown");
});

test("parseNginxConfig：listen / server_name / proxy_pass / ssl_certificate", () => {
  const site = model.parseNginxConfig(
    "/etc/nginx/sites-enabled/agent",
    `
    server {
      listen 8443 ssl http2;  # 控制台
      server_name 182.61.14.89 example.org;
      ssl_certificate /etc/nginx/ssl/agent.crt;
      location / {
        proxy_pass http://127.0.0.1:18870;
      }
    }
    `,
  );
  assert.equal(site.file, "/etc/nginx/sites-enabled/agent");
  assert.deepEqual(site.listen, ["8443 ssl http2"]);
  assert.deepEqual(site.serverName, ["182.61.14.89", "example.org"]);
  assert.deepEqual(site.proxyPass, ["http://127.0.0.1:18870"]);
  assert.deepEqual(site.sslCertificates, ["/etc/nginx/ssl/agent.crt"]);
});

test("parseX509Enddate：解析 notAfter 与剩余天数", () => {
  const now = Date.UTC(2026, 11, 31, 0, 0, 0);
  const out = model.parseX509Enddate("notAfter=Jan 10 00:00:00 2027 GMT\n", now);
  assert.equal(out?.notAfter, "2027-01-10T00:00:00.000Z");
  assert.equal(out?.daysLeft, 10);
  assert.equal(model.parseX509Enddate("garbage", now), null);
});

test("buildListenerFacts：公网监听与放行登记对账", () => {
  const entries: PortEntry[] = [
    { protocol: "tcp", state: "LISTEN", address: "127.0.0.1", port: 18870, peer: "0.0.0.0:*", scope: "loopback", processes: [] },
    { protocol: "tcp", state: "LISTEN", address: "0.0.0.0", port: 8443, peer: "0.0.0.0:*", scope: "any", processes: [{ name: "nginx", pid: 10, fd: 5 }] },
    { protocol: "tcp", state: "LISTEN", address: "*", port: 8080, peer: "*:*", scope: "any", processes: [] },
  ];
  const facts = model.buildListenerFacts(entries, new Set(["tcp/8443"]));
  assert.equal(facts[0]?.exposed, false);
  assert.equal(facts[0]?.allowlisted, false);
  assert.equal(facts[1]?.target, "tcp/8443");
  assert.equal(facts[1]?.exposed, true);
  assert.equal(facts[1]?.allowlisted, true);
  assert.equal(facts[2]?.allowlisted, false);
});

test("parseSsTraffic：解析连接与 TCP 信息行的字节统计", () => {
  const stdout = [
    "tcp ESTAB 0 0 192.168.0.2:41580 113.105.155.199:443 users:((\"doubao\",pid=671516,fd=45))",
    "\t cubic wscale:10,9 bytes_sent:196471 bytes_acked:196472 bytes_received:36995 segs_out:318",
    "tcp LISTEN 0 511 0.0.0.0:8443 0.0.0.0:* users:((\"nginx\",pid=100,fd=13))",
    "\t cubic cwnd:10",
    "udp ESTAB 0 0 127.0.0.1:39068 127.0.0.1:58971 users:((\"adb\",pid=4587,fd=8))",
  ].join("\n");
  const conns = model.parseSsTraffic(stdout);
  assert.equal(conns.length, 3);
  assert.deepEqual(conns[0], {
    protocol: "tcp",
    state: "ESTAB",
    local: "192.168.0.2:41580",
    peer: "113.105.155.199:443",
    process: "doubao",
    pid: 671516,
    rxBytes: 36995,
    txBytes: 196471,
  });
  assert.equal(conns[1]?.rxBytes, null);
  assert.equal(conns[1]?.txBytes, null);
  assert.equal(conns[2]?.protocol, "udp");
  assert.equal(conns[2]?.process, "adb");
});

test("computeInterfaceTraffic：两次采样差分计算速率", () => {
  const prev = [{ name: "eth0", rxBytes: 1000, txBytes: 2000, rxPackets: 10, txPackets: 20, operstate: "up" }];
  const curr = [{ name: "eth0", rxBytes: 2250, txBytes: 2600, rxPackets: 12, txPackets: 24, operstate: "up" }];
  const first = model.computeInterfaceTraffic(null, curr, 0);
  assert.equal(first[0]?.rxRateBps, 0);
  const traffic = model.computeInterfaceTraffic(prev, curr, 2.5);
  // (2250-1000)*8 / 2.5 = 4000 bps；(2600-2000)*8 / 2.5 = 1920 bps
  assert.equal(traffic[0]?.rxRateBps, 4000);
  assert.equal(traffic[0]?.txRateBps, 1920);
  assert.equal(traffic[0]?.operstate, "up");
});

test("流量历史：采样入库、按窗口聚合与尖峰识别", () => {
  const { summarizeTraffic, insertTrafficSamples, pruneTrafficSamples, readTrafficRows } = trafficStore;
  const db = freshDb();
  const base = 1_700_000_000_000;
  // 正常情况下 ~1 kbps；中间有一个 80 kbps 尖峰
  for (let i = 0; i < 10; i += 1) {
    const rx = i === 5 ? 80_000 : 1_000 + i * 10;
    insertTrafficSamples(db, base + i * 15_000, [
      {
        name: "eth0",
        rxBytes: i * 1000,
        txBytes: i * 500,
        rxPackets: i,
        txPackets: i,
        rxRateBps: rx,
        txRateBps: 500,
        operstate: "up",
      },
    ]);
  }
  const rows = readTrafficRows(db, "eth0", base, base + 200_000);
  assert.equal(rows.length, 10);
  const history = summarizeTraffic(rows, 10);
  assert.equal(history.points.length, 10);
  assert.equal(history.spikes.length, 1);
  assert.equal(history.spikes[0]?.rxRateBps, 80_000);
  assert.match(history.spikes[0]?.reason ?? "", /rx/);
  assert.equal(history.stats.maxRxRateBps, 80_000);

  // 清理早于 cutoff 的采样
  assert.equal(pruneTrafficSamples(db, base + 60_000), 4);
  assert.equal(readTrafficRows(db, "eth0", base, base + 200_000).length, 6);
});

test("抓包策略：默认策略护栏、结构化规则生成 BPF、策略参数解析", () => {
  const policy = policyMod.DEFAULT_CAPTURE_POLICY;
  // 默认允许 eth0 + 443
  assert.equal(
    policyMod.validateCaptureRequest(
      { iface: "eth0", proto: "tcp", port: 443, durationSec: 60 },
      policy,
    ),
    null,
  );
  // 接口不在策略内
  assert.match(
    policyMod.validateCaptureRequest({ iface: "lo", proto: "tcp", port: 443, durationSec: 60 }, policy) ?? "",
    /接口 lo 不在抓包策略/,
  );
  // 端口不在策略内
  assert.match(
    policyMod.validateCaptureRequest({ iface: "eth0", proto: "tcp", port: 3306, durationSec: 60 }, policy) ?? "",
    /端口 3306 不在抓包策略/,
  );
  // 策略要求指定端口
  assert.match(
    policyMod.validateCaptureRequest({ iface: "eth0", proto: "tcp", durationSec: 60 }, policy) ?? "",
    /要求指定端口/,
  );
  // 时长超上限
  assert.match(
    policyMod.validateCaptureRequest({ iface: "eth0", proto: "tcp", port: 443, durationSec: 999 }, policy) ?? "",
    /超过策略上限/,
  );
  // 主机白名单为空时不限制主机；非空时必须命中
  const hostPolicy = { ...policy, allowedHosts: ["203.0.113.9"] };
  assert.match(
    policyMod.validateCaptureRequest({ iface: "eth0", proto: "tcp", port: 443, durationSec: 60 }, hostPolicy) ?? "",
    /要求指定主机/,
  );
  assert.equal(
    policyMod.validateCaptureRequest(
      { iface: "eth0", proto: "tcp", port: 443, host: "203.0.113.9", durationSec: 60 },
      hostPolicy,
    ),
    null,
  );

  assert.equal(policyMod.buildCaptureFilter({ proto: "tcp", port: 443 }), "tcp and port 443");
  assert.equal(
    policyMod.buildCaptureFilter({ proto: "tcp", host: "203.0.113.9", port: 443 }),
    "tcp and host 203.0.113.9 and port 443",
  );
  assert.equal(policyMod.buildCaptureFilter({ proto: "icmp" }), "icmp");

  const parsed = policyMod.policyFromArgs({
    interfaces: "eth0, lo",
    ports: "22, 443,443",
    hosts: "",
    maxDurationSec: 90,
    maxPacketsCap: 1000,
  });
  assert.equal(typeof parsed, "object");
  if (typeof parsed !== "string") {
    assert.deepEqual(parsed.interfaces, ["eth0", "lo"]);
    assert.deepEqual(parsed.ports, [22, 443]);
    assert.deepEqual(parsed.allowedHosts, []);
    assert.equal(parsed.maxDurationSec, 90);
    assert.equal(parsed.snaplen, 0);
  }
  assert.equal(typeof policyMod.policyFromArgs({ interfaces: "any", ports: "", maxDurationSec: 60, maxPacketsCap: 10 }), "string");
});

test("抓包 id 校验与生成", () => {
  const id = captures.newCaptureId();
  assert.equal(captures.isValidCaptureId(id), true);
  assert.equal(captures.isValidCaptureId("../etc/passwd"), false);
  assert.equal(captures.isValidCaptureId("short"), false);
});

test("006 迁移与放行登记仓储：upsert / 按 kind 列表 / 删除", () => {
  const db = freshDb();
  const created = store.upsertAllow(db, { kind: "listener", target: "tcp/8443", purpose: "codebuddy 控制台" });
  assert.equal(created.kind, "listener");
  assert.equal(created.purpose, "codebuddy 控制台");

  // 同 (kind, target) 重复 upsert 只更新用途
  const updated = store.upsertAllow(db, { kind: "listener", target: "tcp/8443", purpose: "控制台 TLS" });
  assert.equal(updated.id, created.id);
  assert.equal(updated.purpose, "控制台 TLS");

  store.upsertAllow(db, { kind: "admin_source", target: "113.73.171.14", purpose: "家里宽带" });
  assert.equal(store.countAllow(db), 2);
  assert.equal(store.listAllow(db, "listener").length, 1);
  assert.equal(store.listAllow(db).length, 2);

  assert.equal(store.deleteAllow(db, created.id), true);
  assert.equal(store.deleteAllow(db, created.id), false);
  assert.equal(store.countAllow(db), 1);
});
