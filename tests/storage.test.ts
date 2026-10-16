import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matchPath } from "../src/core/router.ts";
import {
  buildUsage,
  diskStats,
  flattenDisks,
  isUnmountedSpace,
  listDisks,
  listMounts,
  parseDuOutput,
  parseFindmnt,
  parseLsblk,
  usedPercent,
} from "../src/modules/storage/model.ts";
import { storageRoutes } from "../src/modules/storage/routes.ts";
import type { DiskNode, UsageResult } from "../src/modules/storage/types.ts";

// ---------------------------------------------------------------------------
// parseLsblk：设备树（未挂载的分区必须在）
// ---------------------------------------------------------------------------

// 取自本机真实输出裁剪而成（nvme0n1 上有 3 个未挂载的 ext4 分区）。
const LSBLK_SAMPLE = JSON.stringify({
  blockdevices: [
    {
      name: "nvme0n1",
      kname: "nvme0n1",
      type: "disk",
      size: 2000398934016,
      fstype: null,
      label: null,
      uuid: null,
      partlabel: null,
      mountpoints: [],
      model: "BC901 NVMe SK hynix 2048GB",
      tran: "nvme",
      rota: false,
      rm: false,
      children: [
        {
          name: "nvme0n1p1",
          kname: "nvme0n1p1",
          type: "part",
          size: 536870912,
          fstype: "vfat",
          label: null,
          uuid: "1234-ABCD",
          partlabel: null,
          mountpoints: ["/boot/EFI"],
          model: null,
          tran: null,
          rota: false,
          rm: false,
        },
        {
          name: "nvme0n1p2",
          kname: "nvme0n1p2",
          type: "part",
          size: 303431213056,
          fstype: "ext4",
          label: null,
          uuid: null,
          partlabel: "data",
          mountpoints: [],
          model: null,
          tran: null,
          rota: false,
          rm: false,
        },
        {
          name: "nvme0n1p5",
          kname: "nvme0n1p5",
          type: "part",
          size: 32000000000,
          fstype: "swap",
          label: null,
          uuid: null,
          partlabel: null,
          mountpoints: ["[SWAP]"],
          model: null,
          tran: null,
          rota: false,
          rm: false,
        },
        {
          name: "nvme0n1p6",
          kname: "nvme0n1p6",
          type: "part",
          size: 480936574976,
          fstype: "ext4",
          label: null,
          uuid: null,
          partlabel: null,
          // 老版本 lsblk 只有单数 mountpoint —— 两种字段都要认
          mountpoint: "/",
          model: null,
          tran: null,
          rota: false,
          rm: false,
        },
      ],
    },
  ],
});

test("parseLsblk：树结构、单数/复数挂载点、空值为 null", () => {
  const [disk] = parseLsblk(LSBLK_SAMPLE);
  assert.ok(disk);
  assert.equal(disk.path, "/dev/nvme0n1");
  assert.equal(disk.type, "disk");
  assert.equal(disk.parent, null);
  assert.equal(disk.fsType, null);
  assert.equal(disk.children.length, 4);

  const [p1, p2, p5, p6] = disk.children;
  assert.equal(p1?.path, "/dev/nvme0n1p1");
  assert.equal(p1?.parent, "/dev/nvme0n1");
  assert.deepEqual(p1?.mountpoints, ["/boot/EFI"]);
  assert.deepEqual(p2?.mountpoints, []); // ← 未挂载
  assert.deepEqual(p5?.mountpoints, ["[SWAP]"]); // swap 在用，不算未挂载
  assert.deepEqual(p6?.mountpoints, ["/"]); // 单数字段被认出来
  assert.equal(p2?.partLabel, "data");
});

test("parseLsblk：坏 JSON 返回空数组，不抛", () => {
  assert.deepEqual(parseLsblk("not json"), []);
  assert.deepEqual(parseLsblk("{}"), []);
  assert.deepEqual(parseLsblk(""), []);
});

// ---------------------------------------------------------------------------
// 未挂载空间：如实上报，不做判断
// ---------------------------------------------------------------------------

test("isUnmountedSpace：分区未挂载算、有分区的整盘不算、swap 不算、loop 不算", () => {
  const nodes = parseLsblk(LSBLK_SAMPLE);
  const all = flattenDisks(nodes);
  const byName = new Map(all.map((n) => [n.name, n]));

  assert.equal(isUnmountedSpace(byName.get("nvme0n1p2")!), true); // 未挂载 ext4
  assert.equal(isUnmountedSpace(byName.get("nvme0n1p1")!), false); // 挂在 /boot/EFI
  assert.equal(isUnmountedSpace(byName.get("nvme0n1p5")!), false); // swap
  assert.equal(isUnmountedSpace(byName.get("nvme0n1")!), false); // 整盘但有分区

  const bare: DiskNode = {
    ...byName.get("nvme0n1")!,
    children: [],
    mountpoints: [],
  };
  assert.equal(isUnmountedSpace(bare), true); // 裸盘（没分区也没挂载）

  const loop: DiskNode = { ...(byName.get("nvme0n1p2") as DiskNode), type: "loop" };
  assert.equal(isUnmountedSpace(loop), false);
});

test("diskStats：数出磁盘、分区、未挂载容量", () => {
  const nodes = parseLsblk(LSBLK_SAMPLE);
  const stats = diskStats(nodes);
  assert.equal(stats.disks, 1);
  assert.equal(stats.partitions, 4);
  assert.equal(stats.unmountedCount, 1);
  assert.equal(stats.unmountedBytes, 303431213056);
  assert.equal(stats.totalDiskBytes, 2000398934016);
});

// ---------------------------------------------------------------------------
// 使用率口径：必须与 df 一致，不能抄 findmnt 的 USE%
// ---------------------------------------------------------------------------

test("usedPercent：与 df 同口径（排除 ext4 保留块）", () => {
  // 本机根分区实测值：df 报 90%，findmnt 的 USE% 报 85%。
  const used = 403438411776;
  const avail = 47622766592;
  const pct = usedPercent(used, avail);
  assert.ok(Math.abs(pct - 89.44) < 0.05, `期望 ~89.4，实得 ${pct}`);
  assert.ok(pct > 89 && pct < 90, "必须高于 findmnt 的 size 口径（85%）");
  assert.equal(usedPercent(0, 0), 0);
  assert.equal(usedPercent(0, 100), 0);
});

test("parseFindmnt：递归摊平 children、伪文件系统标记、只读识别", () => {
  const sample = JSON.stringify({
    filesystems: [
      {
        target: "/",
        source: "/dev/nvme0n1p6",
        fstype: "ext4",
        options: "rw,relatime",
        size: 472304377856,
        used: 403438411776,
        avail: 47622766592,
        children: [
          {
            target: "/dev",
            source: "devtmpfs",
            fstype: "devtmpfs",
            options: "rw,nosuid",
            size: 8093634560,
            used: 0,
            avail: 8093634560,
            children: [
              {
                target: "/dev/shm",
                source: "tmpfs",
                fstype: "tmpfs",
                options: "rw,nosuid,nodev",
                size: 8213532672,
                used: 3190784,
                avail: 8210341888,
              },
            ],
          },
        ],
      },
      {
        target: "/boot/EFI",
        source: "/dev/nvme0n1p1",
        fstype: "vfat",
        options: "rw,relatime,fmask=0022",
        size: 535805952,
        used: 46489600,
        avail: 489316352,
      },
    ],
  });

  const items = parseFindmnt(sample);
  assert.equal(items.length, 4); // 嵌套的全部摊平
  assert.deepEqual(
    items.map((m) => m.target),
    ["/", "/boot/EFI", "/dev", "/dev/shm"],
  );
  const root = items.find((m) => m.target === "/")!;
  assert.equal(root.pseudo, false);
  assert.equal(root.readOnly, false);
  assert.equal(root.fsType, "ext4");
  assert.equal(items.find((m) => m.target === "/dev")!.pseudo, true);
  assert.equal(items.find((m) => m.target === "/dev/shm")!.pseudo, true);
  assert.equal(items.find((m) => m.target === "/boot/EFI")!.pseudo, false);

  const ro = parseFindmnt(
    JSON.stringify({ filesystems: [{ target: "/m", source: "/dev/sda1", fstype: "ext4", options: "ro,nosuid" }] }),
  );
  assert.equal(ro[0]?.readOnly, true);
  assert.deepEqual(parseFindmnt("nope"), []);
});

// ---------------------------------------------------------------------------
// du 解析与组装
// ---------------------------------------------------------------------------

test("parseDuOutput：NUL 分隔、路径含空格也不切错", () => {
  // 注意：不要写 "\012288" —— `\0` 后面紧跟数字会被当成**八进制转义**（严格模式下直接语法错误）。
  const text = ["8192\t/home/wing/build/README.md", "12288\t/home/wing/build", ""].join("\0");
  assert.deepEqual(parseDuOutput(text), [
    { bytes: 8192, path: "/home/wing/build/README.md" },
    { bytes: 12288, path: "/home/wing/build" },
  ]);

  const spaced = ["4096\t/home/wing/My Documents/notes.txt", "4096\t/home/wing/My Documents", ""].join(
    "\0",
  );
  const parsed = parseDuOutput(spaced);
  assert.equal(parsed[1]?.path, "/home/wing/My Documents");
  assert.deepEqual(parseDuOutput(""), []);
  assert.deepEqual(parseDuOutput("garbage"), []);
});

test("buildUsage：取合计、按占用降序、截断、区分文件与目录", () => {
  const base = "/data";
  const records = parseDuOutput(
    [
      "1000\t/data/small.txt",
      "9000\t/data/big.bin",
      "5000\t/data/subdir",
      "15000\t/data",
      "",
    ].join("\0"),
  );
  const built = buildUsage({
    records,
    base,
    limit: 2,
    isDir: (path) => path === "/data/subdir",
  });

  assert.equal(built.totalBytes, 15000); // 用 du 的合计行
  assert.equal(built.truncated, true);
  assert.deepEqual(
    built.entries.map((e) => [e.name, e.bytes, e.isDir]),
    [
      ["big.bin", 9000, false],
      ["subdir", 5000, true],
    ],
  );
});

test("buildUsage：超时没跑完（缺合计行）时用子项相加，而不是返回 0", () => {
  const records = parseDuOutput(["3000\t/data/a", "7000\t/data/b", ""].join("\0"));
  const built = buildUsage({ records, base: "/data", limit: 10, isDir: () => true });
  assert.equal(built.totalBytes, 10000); // -a -d1 的子项互不重叠，相加就是合计
  assert.equal(built.entries.length, 2);
  assert.equal(built.truncated, false);
});

// ---------------------------------------------------------------------------
// 路由：只读 + 入参校验
// ---------------------------------------------------------------------------

async function call(method: string, fullPath: string) {
  const url = new URL(`http://localhost${fullPath}`);
  for (const route of storageRoutes) {
    if (route.method !== method) continue;
    const params = matchPath(route.path, url.pathname);
    if (params) return await route.handler({ url, params } as never);
  }
  throw new Error(`无匹配路由：${method} ${fullPath}`);
}

test("storage 路由段数互不遮蔽", () => {
  const paths = storageRoutes.map((r) => r.path);
  assert.deepEqual(paths, ["/api/storage/disks", "/api/storage/mounts", "/api/storage/usage"]);
});

test("GET /api/storage/usage：path 校验（空 / 相对 / .. / 不存在 / 不是目录）", async () => {
  assert.equal((await call("GET", "/api/storage/usage")).status, 400);
  assert.equal((await call("GET", "/api/storage/usage?path=relative/x")).status, 400);
  assert.equal((await call("GET", "/api/storage/usage?path=/a/../b")).status, 400);
  assert.equal((await call("GET", "/api/storage/usage?path=/no/such/dir/zzz")).status, 404);
  // 文件不是目录
  assert.equal(
    (await call("GET", `/api/storage/usage?path=${encodeURIComponent("/etc/hostname")}`)).status,
    400,
  );
});

test("GET /api/storage/usage：limit 校验", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sysmgr-storage-"));
  const q = encodeURIComponent(dir);
  assert.equal((await call("GET", `/api/storage/usage?path=${q}&limit=abc`)).status, 400);
  assert.equal((await call("GET", `/api/storage/usage?path=${q}&limit=1`)).status, 400);
  assert.equal((await call("GET", `/api/storage/usage?path=${q}&limit=99999`)).status, 400);
});

test("GET /api/storage/usage：真的统计一层（临时目录）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sysmgr-storage-"));
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "inner.bin"), Buffer.alloc(64 * 1024));
  writeFileSync(join(dir, "top.bin"), Buffer.alloc(128 * 1024));

  const result = await call("GET", `/api/storage/usage?path=${encodeURIComponent(dir)}&limit=20`);
  assert.equal(result.status, undefined);
  const body = result.body as UsageResult;
  assert.equal(body.path, dir);
  assert.equal(body.partial, false);
  assert.equal(body.truncated, false);
  assert.ok(body.totalBytes > 0, "合计应大于 0");
  const names = body.entries.map((e) => e.name).sort();
  assert.deepEqual(names, ["sub", "top.bin"]);
  assert.equal(body.entries.find((e) => e.name === "sub")?.isDir, true);
  assert.equal(body.entries.find((e) => e.name === "top.bin")?.isDir, false);
  // 一层：子目录里的文件**不**单独出现
  assert.equal(body.entries.some((e) => e.name === "inner.bin"), false);
});

// ---------------------------------------------------------------------------
// 实时接线（本机就能跑：lsblk / findmnt 各一次）
// ---------------------------------------------------------------------------

test("listDisks / listMounts：实时接线可用（不依赖具体机器型号）", async () => {
  const disks = await listDisks();
  assert.ok(disks.devices.length > 0, "至少要有一块盘");
  assert.ok(disks.stats.disks >= 1);
  assert.ok(disks.stats.totalDiskBytes > 0);

  const mounts = await listMounts();
  assert.ok(mounts.items.length > 0);
  const root = mounts.items.find((m) => m.target === "/");
  assert.ok(root, "根分区必须在挂载表里");
  assert.equal(root.pseudo, false);
  assert.ok(root.totalBytes > 0);
  assert.ok(root.usedPercent > 0 && root.usedPercent <= 100);
});
