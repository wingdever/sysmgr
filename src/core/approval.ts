import { createHash, createPublicKey, verify } from "node:crypto";

/**
 * 设备批准签名（见 agent-specs `docs/v2/identity/approval.md`）。
 *
 * 纯函数 + 本地读取的校验工具：被 proposals 模块（便于即时反馈）与 root 特权助手
 * （真正的授权执行点）共用，确保两边口径一致。
 */

export type ApprovalChoice = "approve" | "reject";

export interface Approval {
  proposalId: number;
  action: string;
  argsHash: string;
  choice: ApprovalChoice;
  /** Unix 毫秒时间戳。 */
  expires: number;
  /** 签名设备指纹：`SHA256:<base64 无填充>`。 */
  device: string;
  /** ECDSA P-256 / SHA-256，ASN.1 DER，标准 base64。 */
  signature: string;
}

export type ApprovalErrorCode =
  | "approval_required"
  | "approval_invalid"
  | "approval_mismatch"
  | "approval_expired"
  | "approval_replay"
  | "device_unknown";

export type ApprovalResult =
  | { ok: true; approval: Approval; device: string }
  | { ok: false; code: ApprovalErrorCode; message: string };

const HEX64 = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]+$/;

function fail(code: ApprovalErrorCode, message: string): ApprovalResult {
  return { ok: false, code, message };
}

/** 参数规范化 JSON：键按 UTF-16 码元升序、无空白、数字必须是整数。 */
export function canonicalizeJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
    case "string":
      return JSON.stringify(value);
    case "number": {
      if (!Number.isFinite(value) || !Number.isInteger(value)) {
        throw new Error("参数里的数字必须是整数");
      }
      return String(value);
    }
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      return `{${keys
        .map((key) => {
          const item = record[key];
          if (item === undefined) throw new Error(`参数 ${key} 不能是 undefined`);
          return `${JSON.stringify(key)}:${canonicalizeJson(item)}`;
        })
        .join(",")}}`;
    }
    default:
      throw new Error(`参数包含不支持的类型：${typeof value}`);
  }
}

/** 参数规范化 JSON 的 SHA-256，小写十六进制。 */
export function argsHashOf(args: unknown): string {
  const canonical = canonicalizeJson(args ?? {});
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** 设备指纹：`SHA256:` + base64(SHA-256(SPKI DER))（无 `=` 填充）。 */
export function deviceFingerprint(spkiDer: Buffer): string {
  const digest = createHash("sha256").update(spkiDer).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

/** 构造被签名的批准串。 */
export function buildApprovalPayload(fields: Omit<Approval, "signature">): string {
  return [
    "sysmgr-approval/v1",
    `proposal: ${fields.proposalId}`,
    `action: ${fields.action}`,
    `args: ${fields.argsHash}`,
    `choice: ${fields.choice}`,
    `expires: ${fields.expires}`,
    `device: ${fields.device}`,
  ].join("\n");
}

export interface AuthorizedDevice {
  fingerprint: string;
  name: string;
  spkiDer: Buffer;
}

/** 解析设备授权公钥表（agent 的 remote/authorized_keys）。格式非法或无法解码的行跳过。 */
export function parseAuthorizedKeys(text: string): AuthorizedDevice[] {
  const devices: AuthorizedDevice[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [keyB64, ...rest] = line.split(/\s+/);
    if (!keyB64) continue;
    let spkiDer: Buffer;
    try {
      spkiDer = Buffer.from(keyB64, "base64");
      if (spkiDer.length === 0) continue;
      createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    } catch {
      continue;
    }
    devices.push({
      fingerprint: deviceFingerprint(spkiDer),
      name: rest[0] && !rest[0].includes("=") ? rest[0] : "",
      spkiDer,
    });
  }
  return devices;
}

/** 校验批准载荷的字段形状；非法返回 null。 */
export function parseApproval(value: unknown): Approval | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const proposalId = raw.proposalId;
  if (typeof proposalId !== "number" || !Number.isInteger(proposalId) || proposalId <= 0) return null;
  if (typeof raw.action !== "string" || !raw.action) return null;
  if (typeof raw.argsHash !== "string" || !HEX64.test(raw.argsHash)) return null;
  if (raw.choice !== "approve" && raw.choice !== "reject") return null;
  if (typeof raw.expires !== "number" || !Number.isInteger(raw.expires)) return null;
  if (typeof raw.device !== "string" || !FINGERPRINT.test(raw.device)) return null;
  if (typeof raw.signature !== "string" || !raw.signature) return null;
  return {
    proposalId,
    action: raw.action,
    argsHash: raw.argsHash,
    choice: raw.choice,
    expires: raw.expires,
    device: raw.device,
    signature: raw.signature,
  };
}

export interface VerifyOptions {
  approval: unknown;
  /** 请求实际要执行的动作与参数（与批准内容比对）。 */
  action: string;
  args: Record<string, unknown>;
  authorizedKeysText: string;
  now?: number;
}

/** 校验一条设备批准签名：设备在授权表、签名有效、未过期、与当前动作/参数一致。 */
export function verifyApproval(options: VerifyOptions): ApprovalResult {
  const approval = parseApproval(options.approval);
  if (!approval) return fail("approval_invalid", "批准载荷格式非法");

  let argsHash: string;
  try {
    argsHash = argsHashOf(options.args);
  } catch (error) {
    return fail("approval_mismatch", (error as Error).message);
  }

  const devices = parseAuthorizedKeys(options.authorizedKeysText);
  const device = devices.find((item) => item.fingerprint === approval.device);
  if (!device) return fail("device_unknown", "签名设备不在授权公钥表中");

  const payload = Buffer.from(
    buildApprovalPayload({
      proposalId: approval.proposalId,
      action: approval.action,
      argsHash: approval.argsHash,
      choice: approval.choice,
      expires: approval.expires,
      device: approval.device,
    }),
    "utf8",
  );
  let valid = false;
  try {
    valid = verify("sha256", payload, { key: device.spkiDer, format: "der", type: "spki" }, Buffer.from(approval.signature, "base64"));
  } catch {
    valid = false;
  }
  if (!valid) return fail("approval_invalid", "签名无效");

  const now = options.now ?? Date.now();
  if (now > approval.expires) return fail("approval_expired", "批准已过期");

  if (approval.action !== options.action || approval.argsHash !== argsHash) {
    return fail("approval_mismatch", "批准的动作或参数与当前请求不一致");
  }
  return { ok: true, approval, device: approval.device };
}
