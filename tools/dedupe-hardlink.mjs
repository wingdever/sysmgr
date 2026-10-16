#!/usr/bin/env node
// 硬链接去重：把**内容完全相同**的文件合并成同一个 inode（省盘，内容不变）。
//
// 用法：node tools/dedupe-hardlink.mjs <dir> [<dir>...] [--apply] [--quiet]
//   默认 dry-run，只报告将要做什么；--apply 才真的动手。
//
// 为什么需要它：同一份 nvidia / torch 依赖常被多个 Python 环境各装一份。
//   本机实测（2026-10-16）：4 个 venv 的 site-packages 共 24.9 GiB / 180,813 个文件，
//   其中内容**完全相同**的重复上限 4.79 GiB。已合并 55,989 个文件。
//   注意：**只有版本相同的那些**能被合并 —— 版本不同就省不了，重建也一样省不了。
//
// 安全约定（这是会改写十几万个 inode 的操作，所以每一步都要求证据）：
//   1. 必须是**同一个文件系统**上的普通文件（st_dev 必须相同）。
//   2. 判"相同"必须**比内容**：先按 (大小) 分桶，再算 sha256，
//      最后按 (大小, 内容哈希, 权限位) 分组 —— **绝不**凭文件名或大小猜。
//   3. 权限位不同就不合并（否则会把可执行位"传染"给另一个文件）。
//   4. 落盘用 link() 建临时名 + rename() 原子替换，任何一步失败都不破坏原文件。
//   5. 符号链接一律跳过。
//
// 反向操作：需要把合并过的文件再复制成独立 inode（不是一键，但也不是不可逆）。
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstatSync, readdirSync } from "node:fs";
import { link, rename } from "node:fs/promises";
import { join } from "node:path";

const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const quiet = argv.includes("--quiet");
const roots = argv.filter((a) => !a.startsWith("--"));

if (!roots.length) {
  console.error("用法：node tools/dedupe-hardlink.mjs <dir>... [--apply]");
  process.exit(2);
}

// ---------- 扫一遍：按大小分桶 ----------
const bySize = new Map(); // size -> files[]
let scanned = 0;

function walk(dir) {
  let ents;
  try {
    ents = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    const full = join(dir, e.name);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walk(full);
    } else if (st.isFile()) {
      scanned++;
      const bucket = bySize.get(st.size);
      const item = { path: full, size: st.size, mode: st.mode, dev: st.dev, ino: st.ino };
      if (bucket) bucket.push(item);
      else bySize.set(st.size, [item]);
    }
  }
}

for (const r of roots) walk(r);

const candidates = [...bySize.values()].filter((g) => g.length > 1).flat();
if (!quiet) console.log(`  扫描 ${scanned} 个文件；其中 ${candidates.length} 个落在"大小相同"的桶里（待比对内容）`);

// ---------- 算哈希（只算候选，带并发） ----------
function hashFile(path) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(path, { highWaterMark: 1 << 20 })
      .on("data", (d) => h.update(d))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (true) {
        const idx = i++;
        if (idx >= items.length) return;
        out[idx] = await fn(items[idx], idx);
      }
    }),
  );
  return out;
}

let hashed = 0;
const hashes = await mapLimit(candidates, 8, async (f) => {
  try {
    const digest = await hashFile(f.path);
    hashed++;
    if (!quiet && hashed % 5000 === 0) process.stdout.write(`\r  已比对内容 ${hashed}/${candidates.length} …`);
    return digest;
  } catch {
    return null;
  }
});
if (!quiet && hashed) process.stdout.write(`\r  已比对内容 ${hashed}/${candidates.length} 完\n`);

// ---------- 按 (大小, 哈希, 权限) 分组 ----------
const groups = new Map();
candidates.forEach((f, i) => {
  const digest = hashes[i];
  if (!digest) return;
  const key = `${f.size}\u0000${digest}\u0000${f.mode & 0o7777}`;
  const g = groups.get(key);
  if (g) g.push(f);
  else groups.set(key, [f]);
});

// ---------- 落盘：每组留第一个，其余指向它 ----------
let linked = 0;
let reclaimed = 0;
const failures = [];
const byDir = new Map();

for (const group of groups.values()) {
  if (group.length < 2) continue;
  const keeper = group[0];
  for (let i = 1; i < group.length; i++) {
    const victim = group[i];
    if (victim.dev !== keeper.dev) continue; // 跨设备不能 link
    if (victim.ino === keeper.ino) continue; // 已经是同一个 inode
    const top = victim.path.replace(/^.*\/site-packages\//, "").split("/").slice(0, 2).join("/");
    if (apply) {
      const tmp = `${victim.path}.dedupe-tmp`;
      try {
        await link(keeper.path, tmp);
        await rename(tmp, victim.path);
      } catch (error) {
        failures.push(`${victim.path}: ${error.message}`);
        continue;
      }
    }
    linked++;
    reclaimed += victim.size;
    byDir.set(top, (byDir.get(top) ?? 0) + victim.size);
  }
}

console.log("");
console.log(`  ${apply ? "已合并" : "将合并"} ${linked} 个文件 → 回收 ${(reclaimed / 2 ** 30).toFixed(2)} GiB`);
if (!quiet) {
  console.log("  按目录：");
  [...byDir.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .forEach(([d, b]) => console.log(`    ${(b / 2 ** 30).toFixed(2)} GiB  ${d}`));
}
if (failures.length) {
  console.log(`  ⚠️ ${failures.length} 个失败（原文件未动）：`);
  failures.slice(0, 5).forEach((f) => console.log(`    ${f}`));
}
if (!apply) console.log("\n  （dry-run。加 --apply 才真的动手。）");
