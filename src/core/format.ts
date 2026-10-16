/** 体积格式化与解析（纯函数，便于单测）。 */

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/** 字节数 -> 人类可读字符串，例如 1234567 -> "1.2 MiB"。 */
export function humanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${UNITS[unit]}`;
}

const MULTIPLIERS: Record<string, number> = {
  "": 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
};

/** 解析带单位的人类可读体积，例如 "1.2G" / "500M" / "12 KiB" -> 字节数。 */
export function parseHumanBytes(text: string): number {
  const match = /(\d+(?:\.\d+)?)\s*([KMGT]?)i?B?/i.exec(text);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = (match[2] ?? "").toUpperCase();
  return Math.round(amount * (MULTIPLIERS[unit] ?? 1));
}
