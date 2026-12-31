import { registry } from "./app.ts";
import { config } from "./core/config.ts";
import { migrate, openDatabase } from "./core/db.ts";
import { startServer } from "./core/server.ts";
import { dispatchDueProposals } from "./modules/proposals/model.ts";
import { recordTrafficSample } from "./modules/network/model.ts";
import { scanAll as filewatchScanAll } from "./modules/filewatch/model.ts";
import { recordMemorySample } from "./modules/memory/model.ts";

// 打开数据库并应用迁移（幂等）。
const db = openDatabase(config.dbPath);
const migration = migrate(db, config.migrationsDir);
if (migration.applied.length > 0) {
  console.log(`已应用迁移 ${migration.from} → ${migration.to}: ${migration.applied.join(", ")}`);
}

startServer({ registry, db });

// 提议移交调度：把过了缓冲期的已批准提议派工给执行者（进程重启后也能续上）。
const DISPATCH_INTERVAL_MS = 3_000;
let dispatching = false;
const tick = () => {
  if (dispatching) return;
  dispatching = true;
  dispatchDueProposals(db)
    .catch((error) => console.error(`提议移交调度失败：${error instanceof Error ? error.message : String(error)}`))
    .finally(() => {
      dispatching = false;
    });
};
tick();
setInterval(tick, DISPATCH_INTERVAL_MS);

// 网络流量历史采样：按固定间隔写入 traffic_sample（按保留期滚动清理）。
const SAMPLE_INTERVAL_MS = Math.max(5, config.trafficSampleSec) * 1000;
setInterval(() => {
  try {
    recordTrafficSample(db);
  } catch (error) {
    console.error(`流量采样失败：${error instanceof Error ? error.message : String(error)}`);
  }
}, SAMPLE_INTERVAL_MS);

// 文件系统变更时间线：启动后数秒做首轮（基线）扫描，之后按间隔扫描差分。
const FILEWATCH_INTERVAL_MS = Math.max(10, config.filewatchScanSec) * 1000;
const runFilewatch = () => {
  try {
    filewatchScanAll(db);
  } catch (error) {
    console.error(`文件变更扫描失败：${error instanceof Error ? error.message : String(error)}`);
  }
};
setTimeout(runFilewatch, 3_000).unref?.();
setInterval(runFilewatch, FILEWATCH_INTERVAL_MS);

// 内存历史采样：按固定间隔写入 memory_sample（保留期滚动清理）。
const MEMORY_INTERVAL_MS = Math.max(5, config.memorySampleSec) * 1000;
setInterval(() => {
  try {
    recordMemorySample(db);
  } catch (error) {
    console.error(`内存采样失败：${error instanceof Error ? error.message : String(error)}`);
  }
}, MEMORY_INTERVAL_MS);
