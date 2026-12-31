import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  argsHashOf,
  buildApprovalPayload,
  deviceFingerprint,
} from "../src/core/approval.ts";
import { config } from "../src/core/config.ts";
import { migrate, openDatabase } from "../src/core/db.ts";
import { prepare } from "../src/helper/actions.ts";
import * as model from "../src/modules/proposals/model.ts";
import type { ProposalDetail } from "../src/modules/proposals/types.ts";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db, config.migrationsDir);
  return db;
}

// 测试用设备密钥
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
const spkiB64 = spkiDer.toString("base64");
const fingerprint = deviceFingerprint(spkiDer);
const authorizedKeysText = `${spkiB64} test-phone added=2026-01-01T00:00:00.000\n`;

function signApproval(
  proposal: { id: number; action: string; args: Record<string, unknown> },
  choice: "approve" | "reject",
  expires: number,
) {
  const fields = {
    proposalId: proposal.id,
    action: proposal.action,
    argsHash: argsHashOf(proposal.args),
    choice,
    expires,
    device: fingerprint,
  };
  const signature = sign("sha256", Buffer.from(buildApprovalPayload(fields), "utf8"), privateKey).toString(
    "base64",
  );
  return { ...fields, signature };
}

test("提交提议：只接受 approval 级动作，参数经校验并规范化", () => {
  const db = freshDb();
  const now = 1_700_000_000_000;

  const auto = model.submitProposal(db, { action: "services.restart", args: { unit: "nginx.service" } }, now);
  assert.equal(auto.ok, false);

  const unknown = model.submitProposal(db, { action: "nope.action", args: {} }, now);
  assert.equal(unknown.ok, false);

  const badUnit = model.submitProposal(db, { action: "services.stop", args: { unit: "../etc/passwd" } }, now);
  assert.equal(badUnit.ok, false);

  const ok = model.submitProposal(
    db,
    {
      action: "services.stop",
      args: { unit: "nginx.service" },
      facts: [{ kind: "network.listener", port: 8443 }],
      analysis: "控制台由 8443 反代到 18870；停止服务会中断控制台，需要确认",
      rollback: "systemctl start nginx.service",
      source: "server-audit",
    },
    now,
  );
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.proposal.status, "pending");
  assert.equal(ok.proposal.expiresAt, now + model.DEFAULT_EXPIRES_SEC * 1000);
  assert.deepEqual(ok.proposal.args, { unit: "nginx.service" });
  assert.equal(ok.proposal.argsHash, argsHashOf({ unit: "nginx.service" }));
  assert.equal(ok.proposal.facts.length, 1);

  // 原子性：facts 只能引用与动作直接相关的事实
  const mixed = model.submitProposal(
    db,
    {
      action: "apt.upgrade",
      args: {},
      facts: [{ kind: "security.updates" }, { kind: "network.firewall" }],
    },
    now,
  );
  assert.equal(mixed.ok, false);
  if (!mixed.ok) assert.match(mixed.error, /只能引用/);

  // 原子性：analysis 只写本动作，过长被拒
  const tooLong = model.submitProposal(
    db,
    { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }], analysis: "x".repeat(2001) },
    now,
  );
  assert.equal(tooLong.ok, false);

  const clean = model.submitProposal(
    db,
    {
      action: "apt.upgrade",
      args: {},
      facts: [{ kind: "security.updates", total: 350, security: 224 }],
      analysis: "224 个安全更新待安装",
    },
    now,
  );
  assert.equal(clean.ok, true);
});

test("只增不改：新提替代把旧提议标为 superseded", () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const p1 = model.submitProposal(db, { action: "services.stop", args: { unit: "nginx.service" } }, now);
  assert.equal(p1.ok, true);
  if (!p1.ok) return;

  const p2 = model.submitProposal(
    db,
    { action: "services.disable", args: { unit: "nginx.service" }, supersedes: p1.proposal.id },
    now + 1000,
  );
  assert.equal(p2.ok, true);
  if (!p2.ok) return;

  const old = model.proposalDetail(db, p1.proposal.id, now + 1000);
  assert.equal(old?.status, "superseded");
  assert.equal(p2.proposal.supersedes, p1.proposal.id);

  // 已被替代的提议不能再被替代
  const p3 = model.submitProposal(
    db,
    { action: "services.stop", args: { unit: "nginx.service" }, supersedes: p1.proposal.id },
    now + 2000,
  );
  assert.equal(p3.ok, false);
});

test("意见是附件：追加意见不改变提议内容与状态", () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(db, { action: "services.stop", args: { unit: "nginx.service" } }, now);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const commented = model.commentOnProposal(
    db,
    created.proposal.id,
    "desktop-agent",
    "停 nginx 会连带 8443/8444 不可用，建议先确认",
    now + 500,
  );
  assert.equal(commented.ok, true);

  const detail = model.proposalDetail(db, created.proposal.id, now + 600) as ProposalDetail;
  assert.equal(detail.status, "pending");
  assert.equal(detail.analysis, "");
  assert.equal(detail.comments.length, 1);
  assert.equal(detail.comments[0]?.author, "desktop-agent");

  const empty = model.commentOnProposal(db, created.proposal.id, "x", "   ", now);
  assert.equal(empty.ok, false);
});

test("过期：待议提议到期自动变 expired，且不能再决定", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(
    db,
    { action: "services.stop", args: { unit: "nginx.service" }, expiresInSec: 60 },
    now,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const list = model.listProposals(db, {}, now + 61_000);
  assert.equal(list[0]?.status, "expired");

  const decision = await model.decideProposal(
    db,
    created.proposal.id,
    signApproval(created.proposal, "approve", now + 200_000),
    { now: now + 62_000, authorizedKeysText },
  );
  assert.equal(decision.ok, false);
  if (!decision.ok) assert.equal(decision.status, 409);
});

test("决定：拒绝直接落状态；批准经执行器执行并写回结果", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;

  // reject
  const r = model.submitProposal(db, { action: "services.stop", args: { unit: "nginx.service" } }, now);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const rejected = await model.decideProposal(
    db,
    r.proposal.id,
    signApproval(r.proposal, "reject", now + 600_000),
    { now: now + 1000, authorizedKeysText },
  );
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.proposal.status, "rejected");
    assert.equal(rejected.proposal.decisionChoice, "reject");
    assert.equal(rejected.proposal.result, null);
  }

  // approve
  const a = model.submitProposal(db, { action: "services.stop", args: { unit: "nginx.service" } }, now);
  assert.equal(a.ok, true);
  if (!a.ok) return;
  let executedWith: unknown = null;
  const approved = await model.decideProposal(
    db,
    a.proposal.id,
    signApproval(a.proposal, "approve", now + 600_000),
    {
      now: now + 1000,
      authorizedKeysText,
      execute: async (request) => {
        executedWith = request;
        return { ok: true, code: 0, stdout: "done", stderr: "" };
      },
    },
  );
  assert.equal(approved.ok, true);
  if (approved.ok) {
    assert.equal(approved.proposal.status, "executed");
    assert.equal(approved.proposal.result?.ok, true);
    assert.equal(approved.proposal.decisionDevice, fingerprint);
    assert.ok(approved.proposal.executedAt);
  }
  assert.deepEqual((executedWith as { action: string }).action, "services.stop");

  // 已决定的提议不可二次决定
  const again = await model.decideProposal(
    db,
    a.proposal.id,
    signApproval(a.proposal, "approve", now + 600_000),
    { now: now + 2000, authorizedKeysText },
  );
  assert.equal(again.ok, false);
});

test("决定：签名不匹配 / 未知设备 / 过期的批准被拒", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(db, { action: "services.stop", args: { unit: "nginx.service" } }, now);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const unknown = await model.decideProposal(
    db,
    created.proposal.id,
    signApproval(created.proposal, "approve", now + 10_000),
    { now: now + 1000, authorizedKeysText: "" },
  );
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.code, "device_unknown");

  const expired = await model.decideProposal(
    db,
    created.proposal.id,
    signApproval(created.proposal, "approve", now + 100),
    { now: now + 1000, authorizedKeysText },
  );
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, "approval_expired");

  // 仍为 pending，未被错误决定
  assert.equal(model.proposalDetail(db, created.proposal.id, now + 1000)?.status, "pending");
});

test("执行者模型：复杂动作（apt.upgrade）批准后移交 CodeBuddy，由执行者 run 回写结果", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(
    db,
    {
      action: "apt.upgrade",
      args: {},
      facts: [{ kind: "security.updates", total: 350, security: 224 }],
      analysis: "升级安全更新",
    },
    now,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.proposal.executor, "codebuddy");

  // 批准 → 移交派工，不直接执行动作
  let dispatched: { id: number; action: string } | null = null;
  const approved = await model.decideProposal(
    db,
    created.proposal.id,
    signApproval({ id: created.proposal.id, action: created.proposal.action, args: created.proposal.args }, "approve", now + 600_000),
    {
      now: now + 1000,
      graceSec: 0,
      authorizedKeysText,
      dispatch: async (proposal) => {
        dispatched = { id: proposal.id, action: proposal.action };
        return { ok: true, assignmentId: "assign-42" };
      },
      execute: async () => {
        throw new Error("should not execute directly for codebuddy executor");
      },
    },
  );
  assert.equal(approved.ok, true);
  if (!approved.ok) return;
  assert.equal(approved.proposal.status, "approved");
  assert.equal(approved.proposal.executorRef, "assign-42");
  assert.equal(approved.proposal.result, null);
  assert.deepEqual(dispatched, { id: created.proposal.id, action: "apt.upgrade" });

  // 执行者调用 run：用保存的批准对象执行动作并回写结果
  const ran = await model.runApprovedProposal(db, created.proposal.id, {
    execute: async () => ({ ok: true, code: 0, stdout: "upgraded", stderr: "" }),
  });
  assert.equal(ran.ok, true);
  if (ran.ok) {
    assert.equal(ran.proposal.status, "executed");
    assert.equal(ran.proposal.result?.ok, true);
  }

  // 已执行的提议不可再 run
  const again = await model.runApprovedProposal(db, created.proposal.id, {
    execute: async () => ({ ok: true }),
  });
  assert.equal(again.ok, false);
});

test("异步 run：立即返回 accepted，后台执行完成后写回结果；执行中不可重复 run", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(
    db,
    { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }] },
    now,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const id = created.proposal.id;
  await model.decideProposal(
    db,
    id,
    signApproval({ id, action: "apt.upgrade", args: {} }, "approve", now + 600_000),
    { now: now + 1000, graceSec: 0, authorizedKeysText, dispatch: async () => ({ ok: true, assignmentId: "assign-a" }) },
  );
  const started = model.startApprovedProposalRun(db, id, {
    execute: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ok: true, code: 0, stdout: "done", stderr: "" };
    },
  });
  assert.equal(started.ok, true);
  if (started.ok) {
    assert.equal(started.accepted, true);
    assert.equal(started.proposal.status, "approved"); // 立即返回时还没写结果
  }
  const again = model.startApprovedProposalRun(db, id, { execute: async () => ({ ok: true }) });
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.code, "proposal_run_in_flight");

  await new Promise((resolve) => setTimeout(resolve, 60));
  const after = model.proposalDetail(db, id);
  assert.equal(after?.status, "executed");
  assert.equal(after?.result?.ok, true);
});

test("执行者模型：派工失败与 finish 回写", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;

  // 派工失败 → failed
  const p1 = model.submitProposal(
    db,
    { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }] },
    now,
  );
  assert.equal(p1.ok, true);
  if (!p1.ok) return;
  const failedDispatch = await model.decideProposal(
    db,
    p1.proposal.id,
    signApproval({ id: p1.proposal.id, action: p1.proposal.action, args: p1.proposal.args }, "approve", now + 600_000),
    { now: now + 1000, graceSec: 0, authorizedKeysText, dispatch: async () => ({ ok: false, error: "worker offline" }) },
  );
  assert.equal(failedDispatch.ok, true);
  if (failedDispatch.ok) {
    assert.equal(failedDispatch.proposal.status, "failed");
    assert.equal(failedDispatch.proposal.result?.error, "worker offline");
  }

  // 执行者判断不应执行 → finish --fail
  const p2 = model.submitProposal(
    db,
    { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }] },
    now,
  );
  assert.equal(p2.ok, true);
  if (!p2.ok) return;
  await model.decideProposal(
    db,
    p2.proposal.id,
    signApproval({ id: p2.proposal.id, action: p2.proposal.action, args: p2.proposal.args }, "approve", now + 600_000),
    { now: now + 1000, graceSec: 0, authorizedKeysText, dispatch: async () => ({ ok: true, assignmentId: "assign-7" }) },
  );
  const finished = model.finishProposal(db, p2.proposal.id, { ok: false, summary: "磁盘空间不足，未执行" }, now + 5000);
  assert.equal(finished.ok, true);
  if (finished.ok) {
    assert.equal(finished.proposal.status, "failed");
    assert.equal(finished.proposal.result?.summary, "磁盘空间不足，未执行");
  }
});

test("执行中：进度查询、打断（暂停）、恢复", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(
    db,
    { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }], analysis: "升级" },
    now,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const id = created.proposal.id;
  await model.decideProposal(
    db,
    id,
    signApproval({ id, action: "apt.upgrade", args: {} }, "approve", now + 600_000),
    { now: now + 1000, graceSec: 0, authorizedKeysText, dispatch: async () => ({ ok: true, assignmentId: "assign-1" }) },
  );

  // 进度：向执行者查询并回存
  const prog = await model.refreshProposalProgress(db, id, {
    now: now + 2000,
    fetchProgress: async () => ({
      ok: true,
      active: true,
      progress: {
        state: "running",
        acpSessionId: "acp-9",
        text: "正在刷新软件包索引",
        lastTool: { name: "Bash", status: "in_progress" },
      },
    }),
  });
  assert.equal(prog.ok, true);
  if (prog.ok) {
    assert.equal((prog.proposal.progress as { text: string }).text, "正在刷新软件包索引");
    assert.equal(prog.proposal.progressAt, now + 2000);
    assert.equal(prog.proposal.pausedAt, null);
  }

  // 打断：取消 assignment，记录暂停点与会话 id
  let cancelledRef: string | null = null;
  const interrupted = await model.interruptProposal(db, id, {
    now: now + 3000,
    fetchProgress: async () => ({ ok: true, active: true, progress: { acpSessionId: "acp-9", state: "running" } }),
    cancel: async (ref) => {
      cancelledRef = ref;
      return { ok: true };
    },
  });
  assert.equal(interrupted.ok, true);
  assert.equal(cancelledRef, "assign-1");
  if (interrupted.ok) {
    assert.equal(interrupted.proposal.pausedAt, now + 3000);
    assert.equal(interrupted.proposal.executorRef, "assign-1");
  }
  // 已暂停不能再打断
  const again = await model.interruptProposal(db, id, {
    now: now + 3100,
    fetchProgress: async () => ({ ok: true, progress: null }),
    cancel: async () => ({ ok: true }),
  });
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.code, "proposal_not_running");

  // 恢复：以保存的会话 id 派新的 assignment
  let resumedProposal: { id: number; resumeCount: number } | null = null;
  const resumed = await model.resumeProposal(db, id, {
    now: now + 4000,
    dispatch: async (p) => {
      resumedProposal = { id: p.id, resumeCount: p.resumeCount };
      return { ok: true, assignmentId: "assign-2" };
    },
  });
  assert.equal(resumed.ok, true);
  assert.deepEqual(resumedProposal, { id, resumeCount: 0 });
  if (resumed.ok) {
    assert.equal(resumed.proposal.executorRef, "assign-2");
    assert.equal(resumed.proposal.pausedAt, null);
    assert.equal(resumed.proposal.resumeCount, 1);
    assert.equal(resumed.proposal.progress, null);
  }
  // 未暂停不能再恢复
  const resumeAgain = await model.resumeProposal(db, id, {
    now: now + 5000,
    dispatch: async () => ({ ok: true, assignmentId: "nope" }),
  });
  assert.equal(resumeAgain.ok, false);
  if (!resumeAgain.ok) assert.equal(resumeAgain.code, "proposal_not_paused");
});

test("执行中：执行者已产出报告且无结果时，请求进度会据报告收尾", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const created = model.submitProposal(
    db,
    { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }] },
    now,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;
  await model.decideProposal(
    db,
    created.proposal.id,
    signApproval({ id: created.proposal.id, action: "apt.upgrade", args: {} }, "approve", now + 600_000),
    { now: now + 1000, graceSec: 0, authorizedKeysText, dispatch: async () => ({ ok: true, assignmentId: "assign-9" }) },
  );
  const done = await model.refreshProposalProgress(db, created.proposal.id, {
    now: now + 20_000,
    fetchProgress: async () => ({
      ok: true,
      active: false,
      progress: { state: "done", acpSessionId: "acp-9" },
      report: { status: "ready", summary: "升级完成，校验通过", acpSessionId: "acp-9" },
    }),
  });
  assert.equal(done.ok, true);
  if (done.ok) {
    assert.equal(done.proposal.status, "executed");
    assert.equal(done.proposal.result?.ok, true);
    assert.equal(done.proposal.result?.summary, "升级完成，校验通过");
  }
});

test("缓冲期：批准后延迟派工，期间可撤销；到期后 dispatchDueProposals 派工", async () => {
  const db = freshDb();
  const now = 1_700_000_000_000;
  const mk = (label: string) =>
    model.submitProposal(
      db,
      { action: "apt.upgrade", args: {}, facts: [{ kind: "security.updates" }], analysis: label },
      now,
    );

  // A：缓冲期内撤销
  const a = mk("a");
  assert.equal(a.ok, true);
  if (!a.ok) return;
  const dispatched = { ids: [] as number[] };
  const decideA = await model.decideProposal(
    db,
    a.proposal.id,
    signApproval({ id: a.proposal.id, action: a.proposal.action, args: a.proposal.args }, "approve", now + 600_000),
    {
      now: now + 1000,
      graceSec: 60,
      authorizedKeysText,
      dispatch: async (p) => {
        dispatched.ids.push(p.id);
        return { ok: true, assignmentId: "should-not-happen" };
      },
    },
  );
  assert.equal(decideA.ok, true);
  if (!decideA.ok) return;
  assert.equal(decideA.proposal.status, "approved");
  assert.equal(decideA.proposal.executorRef, null);
  assert.equal(decideA.proposal.dispatchAt, now + 1000 + 60_000);
  assert.deepEqual(dispatched.ids, []);

  // 未到期：不派工
  await model.dispatchDueProposals(db, now + 30_000, {
    dispatch: async (p) => {
      dispatched.ids.push(p.id);
      return { ok: true, assignmentId: "late" };
    },
  });
  assert.deepEqual(dispatched.ids, []);

  // 用 reject 签名的设备批准撤销
  const revokeSig = signApproval(
    { id: a.proposal.id, action: a.proposal.action, args: a.proposal.args },
    "reject",
    now + 600_000,
  );
  const revoked = await model.revokeProposal(db, a.proposal.id, revokeSig, {
    now: now + 5000,
    authorizedKeysText,
  });
  assert.equal(revoked.ok, true);
  if (revoked.ok) {
    assert.equal(revoked.proposal.status, "rejected");
    assert.equal(revoked.proposal.result?.summary, "批准已在缓冲期内撤销");
  }
  // 撤销后到期也不派工
  await model.dispatchDueProposals(db, now + 120_000, {
    dispatch: async (p) => {
      dispatched.ids.push(p.id);
      return { ok: true, assignmentId: "should-not-happen" };
    },
  });
  assert.deepEqual(dispatched.ids, []);

  // B：不撤销，到期后派工
  const b = mk("b");
  assert.equal(b.ok, true);
  if (!b.ok) return;
  await model.decideProposal(
    db,
    b.proposal.id,
    signApproval({ id: b.proposal.id, action: b.proposal.action, args: b.proposal.args }, "approve", now + 600_000),
    { now: now + 1000, graceSec: 60, authorizedKeysText, dispatch: async () => ({ ok: true, assignmentId: "nope" }) },
  );
  const handled = await model.dispatchDueProposals(db, now + 62_000, {
    dispatch: async (p) => {
      dispatched.ids.push(p.id);
      return { ok: true, assignmentId: "assign-b" };
    },
  });
  assert.equal(handled, 1);
  assert.deepEqual(dispatched.ids, [b.proposal.id]);
  const after = model.proposalDetail(db, b.proposal.id, now + 62_000);
  assert.equal(after?.executorRef, "assign-b");

  // 已派工后不可撤销
  const lateRevoke = await model.revokeProposal(db, b.proposal.id, revokeSig, {
    now: now + 63_000,
    authorizedKeysText,
  });
  assert.equal(lateRevoke.ok, false);
  if (!lateRevoke.ok) assert.equal(lateRevoke.code, "proposal_not_revocable");
});

test("root 用户级 systemd：仅 approval 动作可用 scope=root-user，命令带 --user 与 /run/user/0 环境", () => {
  const ok = prepare({
    action: "services.stop",
    args: { unit: "openclaw-gateway.service", scope: "root-user" },
  });
  assert.equal(typeof ok, "object");
  const cmd = ok as { argv: string[]; env?: Record<string, string> };
  assert.deepEqual(cmd.argv, ["--user", "stop", "--no-block", "--no-pager", "--no-ask-password", "openclaw-gateway.service"]);
  assert.equal(cmd.env?.XDG_RUNTIME_DIR, "/run/user/0");

  // 自动级动作不允许 root-user（避免不经验签重启 root 的服务）
  const auto = prepare({
    action: "services.restart",
    args: { unit: "openclaw-gateway.service", scope: "root-user" },
  });
  assert.equal(typeof auto, "string");
  assert.match(auto as string, /root-user/);

  // 非法 scope
  assert.equal(
    typeof prepare({ action: "services.stop", args: { unit: "x.service", scope: "other" } }),
    "string",
  );

  // 默认（不传 scope）仍是 system 范围
  const sys = prepare({ action: "services.stop", args: { unit: "nginx.service" } }) as { argv: string[] };
  assert.equal(sys.argv[0], "stop");
});

test("助手内验签：高风险动作需要有效批准签名、单次使用、参数绑定", () => {
  const now = 1_700_000_000_000;
  const dir = mkdtempSync(join(tmpdir(), "sysmgr-approval-"));
  const keysPath = join(dir, "authorized_keys");
  const ledgerPath = join(dir, "used.log");
  writeFileSync(keysPath, authorizedKeysText);

  const approval = signApproval({ id: 7, action: "services.stop", args: { unit: "nginx.service" } }, "approve", now + 60_000);
  const opts = { enforceApproval: true, authorizedKeysPath: keysPath, ledgerPath, now: now + 1000 };

  // 无签名 → approval_required
  const missing = prepare({ action: "services.stop", args: { unit: "nginx.service" } }, opts);
  assert.equal(typeof missing, "string");
  assert.match(missing as string, /^approval_required/);

  // 有效签名 → 构造出 systemctl argv，并记入单次使用
  const ok = prepare(
    { action: "services.stop", args: { unit: "nginx.service" }, approval: { ...approval, proposalId: 7 } },
    opts,
  );
  assert.notEqual(typeof ok, "string");
  assert.deepEqual((ok as { argv: string[] }).argv, [
    "stop",
    "--no-block",
    "--no-pager",
    "--no-ask-password",
    "nginx.service",
  ]);

  // 同一批准重复使用 → approval_replay
  const replay = prepare(
    { action: "services.stop", args: { unit: "nginx.service" }, approval: { ...approval, proposalId: 7 } },
    opts,
  );
  assert.equal(typeof replay, "string");
  assert.match(replay as string, /^approval_replay/);

  // 批准的是 nginx，拿来停 sshd → approval_mismatch（新提议、新签名，未被使用过）
  const mismatchApproval = signApproval(
    { id: 8, action: "services.stop", args: { unit: "nginx.service" } },
    "approve",
    now + 60_000,
  );
  const mismatch = prepare(
    { action: "services.stop", args: { unit: "sshd.service" }, approval: mismatchApproval },
    opts,
  );
  assert.equal(typeof mismatch, "string");
  assert.match(mismatch as string, /^approval_mismatch/);

  // 低风险动作不需要批准
  const restart = prepare({ action: "services.restart", args: { unit: "nginx.service" } }, opts);
  assert.notEqual(typeof restart, "string");
});

test("助手新动作：封禁 IP / 解封 / 收紧凭据权限（参数白名单）", () => {
  const block = prepare({ action: "network.blockIp", args: { ip: "203.0.113.9" } });
  assert.deepEqual((block as { bin: string; argv: string[] }).argv, [
    "-I",
    "INPUT",
    "1",
    "-s",
    "203.0.113.9",
    "-j",
    "DROP",
  ]);

  const unblock6 = prepare({ action: "network.unblockIp", args: { ip: "2001:db8::1" } });
  assert.equal((unblock6 as { bin: string }).bin, config.ip6tables);

  assert.equal(typeof prepare({ action: "network.blockIp", args: { ip: "not-an-ip" } }), "string");
  assert.equal(typeof prepare({ action: "network.blockIp", args: { ip: "127.0.0.1" } }), "string");

  const allowedPath = join(homedir(), ".ssh/authorized_keys");
  const tighten = prepare({ action: "security.tightenPermissions", args: { path: allowedPath } });
  assert.deepEqual((tighten as { argv: string[] }).argv, ["go-rwx", allowedPath]);
  assert.equal(
    typeof prepare({ action: "security.tightenPermissions", args: { path: "/etc/passwd" } }),
    "string",
  );
});
