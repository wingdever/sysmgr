/** memory 模块的领域类型。 */

export interface PsiLine {
  avg10: number;
  avg60: number;
  avg300: number;
  totalUs: number;
}

export interface MemoryPsi {
  some: PsiLine;
  full: PsiLine;
}

export interface MemoryTopProcess {
  pid: number;
  name: string;
  user: string | null;
  rssBytes: number;
  vszBytes: number;
  memPercent: number;
  command: string;
}

export interface MemoryFacts {
  totalBytes: number;
  freeBytes: number;
  availableBytes: number;
  /** 已用 = 总量 - 可用（与 free -m 的 used/available 口径一致）。 */
  usedBytes: number;
  usedPercent: number;
  buffersBytes: number;
  cachedBytes: number;
  sreclaimableBytes: number;
  shmemBytes: number;
  slabBytes: number;
  pageTablesBytes: number;
  kernelStackBytes: number;
  dirtyBytes: number;
  writebackBytes: number;
  swapTotalBytes: number;
  swapFreeBytes: number;
  swapUsedBytes: number;
  swapUsedPercent: number;
  commitLimitBytes: number;
  committedAsBytes: number;
  hugePagesTotal: number;
  hugePagesFree: number;
  hugePagesSizeBytes: number;
  psi: MemoryPsi | null;
  pressure: "ok" | "warn" | "high";
  topProcesses: MemoryTopProcess[];
}

export interface MemoryHistoryPoint {
  t: number;
  usedPercentAvg: number;
  usedPercentMax: number;
  availableBytesMin: number;
  psiSome10Max: number | null;
  samples: number;
}

export interface MemoryHistory {
  hours: number;
  points: MemoryHistoryPoint[];
  stats: {
    avgUsedPercent: number;
    maxUsedPercent: number;
    minAvailableBytes: number;
    maxSwapUsedPercent: number;
  };
  /** 内存压力高的时段（usedPercent ≥ 90 或 PSI some avg10 ≥ 10）。 */
  pressureEvents: Array<{ t: number; usedPercentMax: number; psiSome10Max: number | null }>;
}
