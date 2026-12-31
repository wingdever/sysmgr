import type { DatabaseSync } from "node:sqlite";
import type { InterfaceTraffic } from "./types.ts";

/** traffic_sample 表的一行。 */
export interface TrafficSampleRow {
  at: number;
  rxRateBps: number;
  txRateBps: number;
}

export interface TrafficPoint {
  t: number;
  rxRateBps: number;
  txRateBps: number;
  maxRxRateBps: number;
  maxTxRateBps: number;
  samples: number;
}

export interface TrafficHistory {
  interface: string;
  hours: number;
  points: TrafficPoint[];
  stats: { avgRxRateBps: number; avgTxRateBps: number; maxRxRateBps: number; maxTxRateBps: number };
  /** 疑似异常点：速率显著高于均值（> mean + 2σ 且 > 4×均值，且 > 1 kbps）。 */
  spikes: Array<{ t: number; rxRateBps: number; txRateBps: number; reason: string }>;
}

/** 写入一批接口采样（每个接口一行）。 */
export function insertTrafficSamples(
  db: DatabaseSync,
  now: number,
  interfaces: readonly InterfaceTraffic[],
): void {
  const stmt = db.prepare(
    `INSERT INTO traffic_sample
       (sampled_at, interface, rx_bytes, tx_bytes, rx_rate_bps, tx_rate_bps, operstate)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const item of interfaces) {
    stmt.run(
      now,
      item.name,
      Math.round(item.rxBytes),
      Math.round(item.txBytes),
      Math.round(item.rxRateBps),
      Math.round(item.txRateBps),
      item.operstate,
    );
  }
}

/** 清理早于 cutoff 的采样。 */
export function pruneTrafficSamples(db: DatabaseSync, cutoff: number): number {
  const result = db.prepare("DELETE FROM traffic_sample WHERE sampled_at < ?").run(cutoff);
  return Number(result.changes);
}

/** 读出某接口最近 hours 小时的采样（升序）。 */
export function readTrafficRows(
  db: DatabaseSync,
  iface: string,
  since: number,
  until: number,
): TrafficSampleRow[] {
  const rows = db
    .prepare(
      `SELECT sampled_at AS at, rx_rate_bps AS rxRateBps, tx_rate_bps AS txRateBps
         FROM traffic_sample
        WHERE interface = ? AND sampled_at >= ? AND sampled_at <= ?
        ORDER BY sampled_at ASC`,
    )
    .all(iface, since, until) as unknown as TrafficSampleRow[];
  return rows.map((row) => ({
    at: Number(row.at),
    rxRateBps: Number(row.rxRateBps),
    txRateBps: Number(row.txRateBps),
  }));
}

/** 把采样按时间分桶聚合（最多 maxPoints 个点），并计算统计量与疑似尖峰。 */
export function summarizeTraffic(rows: readonly TrafficSampleRow[], maxPoints = 240): TrafficHistory {
  const points: TrafficPoint[] = [];
  const sorted = [...rows].sort((a, b) => a.at - b.at);
  if (sorted.length === 0) {
    return {
      interface: "",
      hours: 0,
      points: [],
      stats: { avgRxRateBps: 0, avgTxRateBps: 0, maxRxRateBps: 0, maxTxRateBps: 0 },
      spikes: [],
    };
  }
  const bucketCount = Math.min(sorted.length, Math.max(1, maxPoints));
  const start = sorted[0]!.at;
  const span = Math.max(1, sorted[sorted.length - 1]!.at - start);
  const bucketMs = span / bucketCount;
  const buckets = new Map<number, TrafficSampleRow[]>();
  for (const row of sorted) {
    const idx = Math.min(bucketCount - 1, Math.floor((row.at - start) / bucketMs));
    const key = start + idx * bucketMs;
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  for (const [t, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const avg = (pick: (r: TrafficSampleRow) => number) =>
      Math.round(list.reduce((sum, r) => sum + pick(r), 0) / list.length);
    points.push({
      t: Math.round(t),
      rxRateBps: avg((r) => r.rxRateBps),
      txRateBps: avg((r) => r.txRateBps),
      maxRxRateBps: Math.max(...list.map((r) => r.rxRateBps)),
      maxTxRateBps: Math.max(...list.map((r) => r.txRateBps)),
      samples: list.length,
    });
  }

  const avgRx = points.reduce((s, p) => s + p.rxRateBps, 0) / points.length;
  const avgTx = points.reduce((s, p) => s + p.txRateBps, 0) / points.length;
  const variance = (pick: (p: TrafficPoint) => number, mean: number) =>
    points.reduce((s, p) => s + (pick(p) - mean) ** 2, 0) / points.length;
  const stdRx = Math.sqrt(variance((p) => p.rxRateBps, avgRx));
  const stdTx = Math.sqrt(variance((p) => p.txRateBps, avgTx));
  const thresholdRx = Math.max(avgRx * 4, avgRx + 2 * stdRx, 1000);
  const thresholdTx = Math.max(avgTx * 4, avgTx + 2 * stdTx, 1000);
  const spikes: TrafficHistory["spikes"] = [];
  for (const p of points) {
    const rx = p.rxRateBps > thresholdRx;
    const tx = p.txRateBps > thresholdTx;
    if (!rx && !tx) continue;
    spikes.push({
      t: p.t,
      rxRateBps: p.rxRateBps,
      txRateBps: p.txRateBps,
      reason: [rx ? "rx 尖峰" : "", tx ? "tx 尖峰" : ""].filter(Boolean).join(" / "),
    });
  }
  return {
    interface: "",
    hours: 0,
    points,
    stats: {
      avgRxRateBps: Math.round(avgRx),
      avgTxRateBps: Math.round(avgTx),
      maxRxRateBps: Math.max(...points.map((p) => p.rxRateBps)),
      maxTxRateBps: Math.max(...points.map((p) => p.txRateBps)),
    },
    spikes,
  };
}
