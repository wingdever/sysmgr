import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatMode,
  isTightPermission,
  parseAuthLog,
  parseFailedUnits,
  parseFindLines,
  parseSshdConfig,
  parseSshdEffective,
} from "../src/modules/security/model.ts";

test("parseSshdEffective：键小写、重复键以逗号连接", () => {
  const out = parseSshdEffective(
    ["port 22", "permitrootlogin no", "passwordauthentication no", "port 2222", "listenaddress 0.0.0.0:22"].join("\n"),
  );
  assert.equal(out["permitrootlogin"], "no");
  assert.equal(out["passwordauthentication"], "no");
  assert.equal(out["port"], "22, 2222");
  assert.equal(out["listenaddress"], "0.0.0.0:22");
});

test("parseSshdConfig：去掉注释、跳过 Match / Include", () => {
  const out = parseSshdConfig(
    ["# comment", "PermitRootLogin prohibit-password", "Include /etc/ssh/sshd_config.d/*.conf", "Match User x", "PasswordAuthentication no"].join("\n"),
  );
  assert.equal(out["permitrootlogin"], "prohibit-password");
  assert.equal("include" in out, false);
  assert.equal(out["passwordauthentication"], "no");
});

test("parseAuthLog：统计失败来源并收集成功登录", () => {
  const text = [
    "2026-12-31T10:00:00+0800 host sshd[1]: Failed password for root from 1.2.3.4 port 22 ssh2",
    "2026-12-31T10:00:01+0800 host sshd[2]: Failed password for invalid user admin from 1.2.3.4 port 22 ssh2",
    "2026-12-31T10:00:02+0800 host sshd[3]: Failed publickey for nobody from 5.6.7.8 port 22 ssh2",
    "2026-12-31T10:01:00+0800 host sshd[4]: Accepted publickey for agent from 113.73.171.14 port 50000 ssh2",
  ].join("\n");
  const parsed = parseAuthLog(text);
  assert.equal(parsed.failures.total, 3);
  assert.deepEqual(parsed.failures.byIp, [
    { ip: "1.2.3.4", count: 2 },
    { ip: "5.6.7.8", count: 1 },
  ]);
  assert.equal(parsed.failures.samples.length, 3);
  assert.deepEqual(parsed.accepted, [
    { time: "2026-12-31T10:01:00+0800", method: "publickey", user: "agent", ip: "113.73.171.14" },
  ]);
});

test("parseFailedUnits：解析 systemctl --failed --plain", () => {
  const out = parseFailedUnits(
    [
      "  UNIT                LOAD   ACTIVE SUB    DESCRIPTION",
      "● foo.service         loaded failed failed Foo daemon",
      "  bar.timer           loaded failed failed Bar timer",
      "",
      "Legend: LOAD   → Reflects whether the unit definition was properly loaded.",
      "2 loaded units listed.",
    ].join("\n"),
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    unit: "foo.service",
    load: "loaded",
    active: "failed",
    sub: "failed",
    description: "Foo daemon",
  });
  assert.equal(out[1]?.unit, "bar.timer");
});

test("parseFindLines：解析路径、时间、权限三列", () => {
  const out = parseFindLines(
    "/home/agent/Projects/kb-tree/CODEBUDDY.local.md\t2026-12-30 12:00\t644\n/path/with\tspace\n",
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    path: "/home/agent/Projects/kb-tree/CODEBUDDY.local.md",
    mtime: "2026-12-30 12:00",
    mode: "644",
  });
  assert.equal(out[1]?.path, "/path/with");
  assert.equal(out[1]?.mode, null);
});

test("权限判定：只收紧，组与其他用户无权限即合格", () => {
  assert.equal(isTightPermission(0o600), true);
  assert.equal(isTightPermission(0o700), true);
  assert.equal(isTightPermission(0o640), false);
  assert.equal(isTightPermission(0o644), false);
  assert.equal(isTightPermission(0o755), false);
  assert.equal(formatMode(0o100600), "600");
  assert.equal(formatMode(0o40700), "700");
});
