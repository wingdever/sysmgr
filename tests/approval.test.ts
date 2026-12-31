import assert from "node:assert/strict";
import { test } from "node:test";
import {
  argsHashOf,
  buildApprovalPayload,
  canonicalizeJson,
  deviceFingerprint,
  parseApproval,
  parseAuthorizedKeys,
  verifyApproval,
} from "../src/core/approval.ts";

// 来自 agent-specs docs/v2/identity/approval.md 的测试向量（测试专用私钥）
const VECTOR_SPKI =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQutaEzkEhqxSkOqwVX4duquATLshaVrZIWR3J4t3SamfqYgb71VJ/9Y6jNVEPxcMVnUKsS595oAJcNkbid42AQ==";
const VECTOR_FP = "SHA256:NWWKnPEINRgM+SwFDQuYOPrd0Gh5wEpo7wyeFUQRCWM";
const VECTOR_SIG =
  "MEUCIQDIiUPwm64FDFk/T9d5EGeudX7UhXVIsF557a6NgNlPOQIgcc14iZVgBrrKeJNw9EvQWDLhSRZ8PllhlZRtYSsmx3Y=";
const AUTH_KEYS = `# 测试设备\n${VECTOR_SPKI} test-phone added=2026-01-01T00:00:00.000\n`;
const VECTOR_APPROVAL = {
  proposalId: 42,
  action: "services.stop",
  argsHash: "8800b5d13f899797ce0d95d81aa77e04ba63c633151822427676895e0fa60066",
  choice: "approve" as const,
  expires: 1798732800000,
  device: VECTOR_FP,
  signature: VECTOR_SIG,
};

test("canonicalizeJson：键排序、无空白、整数", () => {
  assert.equal(canonicalizeJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(canonicalizeJson({ unit: "nginx.service" }), '{"unit":"nginx.service"}');
  assert.equal(canonicalizeJson([3, 1, 2]), "[3,1,2]");
  assert.throws(() => canonicalizeJson({ x: 1.5 }), /整数/);
  assert.throws(() => canonicalizeJson({ x: undefined }), /undefined/);
});

test("argsHashOf 与规范向量一致", () => {
  assert.equal(
    argsHashOf({ unit: "nginx.service" }),
    "8800b5d13f899797ce0d95d81aa77e04ba63c633151822427676895e0fa60066",
  );
  assert.equal(argsHashOf({ a: 1, b: 2 }), argsHashOf({ b: 2, a: 1 }));
});

test("签名串与向量一致", () => {
  const text = buildApprovalPayload({
    proposalId: 42,
    action: "services.stop",
    argsHash: VECTOR_APPROVAL.argsHash,
    choice: "approve",
    expires: 1798732800000,
    device: VECTOR_FP,
  });
  assert.equal(
    text,
    [
      "sysmgr-approval/v1",
      "proposal: 42",
      "action: services.stop",
      "args: 8800b5d13f899797ce0d95d81aa77e04ba63c633151822427676895e0fa60066",
      "choice: approve",
      "expires: 1798732800000",
      `device: ${VECTOR_FP}`,
    ].join("\n"),
  );
});

test("parseAuthorizedKeys：解析 SPKI、指纹与名称，跳过注释和坏行", () => {
  const devices = parseAuthorizedKeys(`# comment\n${VECTOR_SPKI} test-phone added=2026-01-01\nnot-a-key bad\n`);
  assert.equal(devices.length, 1);
  assert.equal(devices[0]?.fingerprint, VECTOR_FP);
  assert.equal(devices[0]?.name, "test-phone");
  assert.equal(deviceFingerprint(devices[0]!.spkiDer), VECTOR_FP);
});

test("verifyApproval：规范向量通过", () => {
  const result = verifyApproval({
    approval: VECTOR_APPROVAL,
    action: "services.stop",
    args: { unit: "nginx.service" },
    authorizedKeysText: AUTH_KEYS,
    now: 1798732700000,
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.device, VECTOR_FP);
});

test("verifyApproval：参数不一致 / 过期 / 未知设备 / 篡改签名 分别拒绝", () => {
  const base = {
    approval: VECTOR_APPROVAL,
    action: "services.stop",
    args: { unit: "nginx.service" },
    authorizedKeysText: AUTH_KEYS,
    now: 1798732700000,
  };
  const mismatch = verifyApproval({ ...base, args: { unit: "sshd.service" } });
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.equal(mismatch.code, "approval_mismatch");

  const expired = verifyApproval({ ...base, now: 1798732800001 });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, "approval_expired");

  const unknown = verifyApproval({ ...base, authorizedKeysText: "" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.code, "device_unknown");

  const badSig = verifyApproval({
    ...base,
    approval: { ...VECTOR_APPROVAL, signature: "AAAA" },
  });
  assert.equal(badSig.ok, false);
  if (!badSig.ok) assert.equal(badSig.code, "approval_invalid");

  assert.equal(parseApproval({ ...VECTOR_APPROVAL, choice: "maybe" }), null);
});
