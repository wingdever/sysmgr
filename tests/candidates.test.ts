import assert from "node:assert/strict";
import { test } from "node:test";
import { candidatesFromFacts, type CandidateFacts } from "../src/modules/proposals/candidates.ts";
import { prepare } from "../src/helper/actions.ts";
import { config } from "../src/core/config.ts";

function facts(): CandidateFacts {
  return {
    listeners: {
      entries: [],
      exposed: 2,
      unlisted: [
        {
          protocol: "tcp",
          address: "0.0.0.0",
          port: 8080,
          scope: "any",
          exposed: true,
          allowlisted: false,
          target: "tcp/8080",
          processes: [{ name: "myapp", pid: 10, fd: 6 }],
        },
        {
          protocol: "tcp",
          address: "*",
          port: 8080,
          scope: "any",
          exposed: true,
          allowlisted: false,
          target: "tcp/8080",
          processes: [{ name: "myapp", pid: 10, fd: 7 }],
        },
        {
          protocol: "tcp",
          address: "0.0.0.0",
          port: 8443,
          scope: "any",
          exposed: true,
          allowlisted: true,
          target: "tcp/8443",
          processes: [],
        },
      ],
    },
    credentials: {
      issues: 1,
      unitsWithPlainEnv: [
        { file: "/home/agent/.config/systemd/user/agent-host.service", keys: ["AGENT_AUTH_TOKEN"] },
      ],
      notes: [],
      items: [
        {
          path: "/home/agent/Projects/agent/data",
          label: "agent 数据目录",
          kind: "dir",
          expectedMode: "700",
          exists: true,
          mode: "775",
          owner: "agent",
          ok: false,
        },
        {
          path: "/home/agent/.ssh/authorized_keys",
          label: "~/.ssh/authorized_keys",
          kind: "file",
          expectedMode: "600",
          exists: true,
          mode: "600",
          owner: "agent",
          ok: true,
        },
      ],
    },
    sshd: {
      source: "helper",
      partial: false,
      config: { permitrootlogin: "prohibit-password", passwordauthentication: "no", permitemptypasswords: "no" },
    },
    updates: {
      available: true,
      total: 350,
      security: 224,
      updates: [],
      source: "apt list --upgradable",
    },
    services: {
      systemFailed: [
        { unit: "foo.service", load: "loaded", active: "failed", sub: "failed", description: "Foo" },
      ],
      userFailed: [],
    },
  };
}

test("确定性候选：公网监听去重、凭据权限、安全更新、失败单元", () => {
  const items = candidatesFromFacts(facts());
  const byRule = (rule: string) => items.filter((item) => item.rule === rule);

  // 8080 两条只算一条；已放行的 8443 不出现
  const listeners = byRule("listener-not-allowlisted");
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0]?.title, "公网监听未放行：tcp/8080");

  const cred = byRule("credential-permissions");
  assert.equal(cred.length, 1);
  assert.equal(cred[0]?.suggestedAction?.action, "security.tightenPermissions");
  assert.equal(cred[0]?.suggestedAction?.tier, "auto");

  const plainEnv = byRule("unit-plain-env");
  assert.equal(plainEnv.length, 1);
  assert.deepEqual(plainEnv[0]?.facts, [
    {
      kind: "security.unit",
      file: "/home/agent/.config/systemd/user/agent-host.service",
      keys: ["AGENT_AUTH_TOKEN"],
    },
  ]);

  const updates = byRule("security-updates");
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.severity, "high");
  assert.equal(updates[0]?.suggestedAction?.action, "apt.upgrade");
  assert.equal(updates[0]?.suggestedAction?.tier, "approval");

  const failed = byRule("failed-unit");
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.suggestedAction?.action, "services.restart");
  assert.equal(failed[0]?.suggestedAction?.tier, "auto");

  // 按严重程度排序：高（安全更新）在最前
  assert.equal(items[0]?.severity, "high");
});

test("确定性候选：sshd 弱配置", () => {
  const base = facts();
  base.sshd = {
    source: "helper",
    partial: false,
    config: { permitrootlogin: "yes", passwordauthentication: "yes", permitemptypasswords: "yes" },
  };
  const sshd = candidatesFromFacts(base).filter((item) => item.rule === "sshd-config");
  assert.equal(sshd.length, 3);
  assert.equal(sshd.filter((item) => item.severity === "high").length, 2);
});

test("apt.upgrade 属高风险动作：助手在启用批准校验时要求批准签名", () => {
  const blocked = prepare({ action: "apt.upgrade", args: {} }, { enforceApproval: true });
  assert.equal(typeof blocked, "string");
  assert.match(blocked as string, /^approval_required/);

  // 未启用批准校验时（本地默认）可构造 argv
  const cmd = prepare({ action: "apt.upgrade", args: {} });
  assert.equal(typeof cmd, "object");
  assert.equal((cmd as { bin: string }).bin, config.aptGet);
  assert.deepEqual((cmd as { argv: string[] }).argv.slice(-4), [
    "Dpkg::Options::=--force-confdef",
    "-o",
    "Dpkg::Options::=--force-confold",
    "upgrade",
  ]);
});
