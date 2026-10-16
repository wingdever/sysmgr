import { registry } from "./app.ts";
import { config } from "./core/config.ts";
import { migrate, openDatabase } from "./core/db.ts";
import { startServer } from "./core/server.ts";

// 打开数据库并应用迁移（幂等）。
const db = openDatabase(config.dbPath);
const migration = migrate(db, config.migrationsDir);
if (migration.applied.length > 0) {
  console.log(`已应用迁移 ${migration.from} → ${migration.to}: ${migration.applied.join(", ")}`);
}

startServer({ registry, db });
