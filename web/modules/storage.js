// storage 模块视图：磁盘 / 分区 / 挂载点 / 谁在吃盘。
//
// 全只读。三个接口各管一段：
//   /api/storage/disks  → 块设备树（**含未挂载的分区**）+ 汇总数字
//   /api/storage/mounts → 挂载点 + 用量（使用率按 df 口径，与首页一致）
//   /api/storage/usage  → 某个目录的**一层**占用（du，慢，按需点）
//
// 通用原语（.btn/.toolbar/.grid/.cards/.alert/.muted）来自 /styles.css；
// 本模块专用类自带在 /modules/storage.css。
import { api, el, clear, cards, bytesToHuman, loadStyle, setStatus } from "/lib.js";

/** 自建表格：`table()` 不支持行/单元格级样式，这里需要（高亮未挂载、内嵌进度条）。 */
function dataTable(headers, rows) {
  return el("table", { class: "grid st-table" }, [
    el("thead", {}, [el("tr", {}, headers.map((h) => el("th", { text: h })))]),
    el(
      "tbody",
      {},
      rows.map((row) =>
        el(
          "tr",
          { class: row.class ?? "" },
          row.cells.map((cell) =>
            cell instanceof Node ? cell : el("td", { text: String(cell ?? "") }),
          ),
        ),
      ),
    ),
  ]);
}

/** 使用率条（.st-bar-fill 的宽度与颜色分档）。 */
function bar(percent) {
  const value = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  const level = value >= 90 ? "bad" : value >= 75 ? "warn" : "ok";
  return el("td", { class: "st-bar-cell" }, [
    el("div", { class: "st-bar" }, [
      el("div", { class: `st-bar-fill ${level}`, style: `width:${value.toFixed(1)}%` }),
    ]),
    el("span", { class: "st-bar-text", text: `${value.toFixed(1)}%` }),
  ]);
}

/** 块设备树 → 表格行（缩进表示父子关系）。 */
function diskRows(nodes, depth = 0) {
  const rows = [];
  for (const node of nodes) {
    // 与后端 isUnmountedSpace() 同口径：分区未挂载即算；"光杆"整盘也算；
    // 有分区的整盘 / swap / loop / 光驱不算。
    const bare = node.type === "disk" && node.children.length === 0;
    const unmounted =
      (node.type === "part" || bare) && node.mountpoints.length === 0;

    const nameCell = el("td", {}, [
      el("span", { class: "st-indent", text: "  ".repeat(depth) }),
      el("span", { class: `mono ${node.type === "disk" ? "st-disk" : ""}`, text: node.name }),
      unmounted ? el("span", { class: "st-chip st-chip-warn", text: "未挂载" }) : null,
    ]);

    rows.push({
      class: unmounted ? "st-unmounted" : "",
      cells: [
        nameCell,
        node.type,
        bytesToHuman(node.sizeBytes),
        node.fsType ?? "—",
        node.label ?? node.partLabel ?? "—",
        node.mountpoints.length
          ? el("span", { class: "mono", text: node.mountpoints.join(", ") })
          : el("span", { class: "muted", text: bare || node.type === "part" ? "—" : "（见分区）" }),
        node.model ? el("span", { class: "muted", text: node.model }) : "—",
      ],
    });
    rows.push(...diskRows(node.children, depth + 1));
  }
  return rows;
}

/** 设备树的深度优先遍历（生成器）。 */
function* walkDevices(nodes) {
  for (const node of nodes) {
    yield node;
    yield* walkDevices(node.children);
  }
}

/**
 * 「未挂载」按文件系统拆开（纯事实，不做判断）。
 * 这一步很关键：把 9 个未挂载分区笼统说成 1.7 TiB 会误导 ——
 * 真正空着待用的 ext4，与另一套系统的 ntfs，完全不是一回事。
 */
function unmountedBreakdown(devices) {
  const groups = new Map();
  for (const node of walkDevices(devices)) {
    const bare = node.type === "disk" && node.children.length === 0;
    if ((node.type !== "part" && !bare) || node.mountpoints.length > 0) continue;
    const key = node.fsType ?? "无文件系统";
    const group = groups.get(key) ?? { count: 0, bytes: 0 };
    group.count += 1;
    group.bytes += node.sizeBytes;
    groups.set(key, group);
  }
  const parts = [...groups.entries()]
    .sort((a, b) => b[1].bytes - a[1].bytes)
    .map(([fs, group]) => `${fs} ${group.count} 个 / ${bytesToHuman(group.bytes)}`);
  return el("p", {
    class: "muted st-note",
    text: parts.length ? `按文件系统分：${parts.join(" · ")}` : "",
  });
}

function devicesSection(disks) {
  const stats = disks.stats;
  return el("div", {}, [
    el("p", {
      class: "muted",
      text:
        `合计 ${stats.disks} 块磁盘 / ${stats.partitions} 个分区；其中 ` +
        `${stats.unmountedCount} 个分区未挂载，共 ${bytesToHuman(stats.unmountedBytes)}。`,
    }),
    unmountedBreakdown(disks.devices),
    el("p", {
      class: "muted st-note",
      text:
        "未挂载 ≠ 空闲：其它操作系统的分区（ntfs）也会列在这里。代码不做判断，" +
        "只如实上报 —— 哪块能动、哪块不能，只有你知道。",
    }),
    dataTable(
      ["设备", "类型", "大小", "文件系统", "标签", "挂载点", "型号"],
      diskRows(disks.devices),
    ),
  ]);
}

function mountsSection(mounts, rootMount) {
  const out = el("div");
  const toggle = el("input", { type: "checkbox", id: "st-show-pseudo" });

  function draw() {
    const showPseudo = toggle.checked;
    const items = mounts.items.filter((m) => showPseudo || !m.pseudo);
    clear(out);
    out.append(
      items.length
        ? dataTable(
            ["挂载点", "设备", "类型", "总计", "已用", "可用", "用量"],
            items.map((m) => ({
              class: m.pseudo ? "st-pseudo" : "",
              cells: [
                el("span", { class: "mono", text: m.target }),
                el("span", { class: "mono muted", text: m.source || "—" }),
                m.fsType + (m.readOnly ? " (ro)" : ""),
                bytesToHuman(m.totalBytes),
                bytesToHuman(m.usedBytes),
                bytesToHuman(m.freeBytes),
                bar(m.usedPercent),
              ],
            })),
          )
        : el("p", { class: "muted", text: "没有可显示的挂载点。" }),
    );
  }

  toggle.addEventListener("change", draw);

  const wrap = el("div", {}, [
    el("div", { class: "toolbar" }, [
      el("label", { class: "st-toggle", for: "st-show-pseudo" }, [
        toggle,
        el("span", { text: ` 显示伪文件系统（proc / tmpfs / cgroup…，共 ${mounts.pseudo} 个）` }),
      ]),
      rootMount
        ? el("span", {
            class: "muted",
            text: `根分区 ${rootMount.usedPercent.toFixed(1)}%（df 口径：已用 ÷（已用＋可用），已排除 ext4 保留块）`,
          })
        : null,
    ]),
    el("p", {
      class: "muted st-note",
      text:
        "使用率刻意**不用** findmnt 自带的 USE%（那个按 size 算）：本机根分区 df 是 90%、" +
        "findmnt 是 85%，差 5 个百分点，够让人误判「还有余量」。",
    }),
    out,
  ]);
  draw();
  return wrap;
}

/** 「谁在吃盘」：输入路径 → du 一层 → 结果表；目录行可点进去。 */
function usageSection(home) {
  const input = el("input", {
    class: "st-input",
    type: "text",
    value: home,
    placeholder: "绝对路径，如 /home/wing 或 /var/cache",
    spellcheck: "false",
  });
  const out = el("div", { class: "st-usage-out" });

  function parentOf(path) {
    const trimmed = path.replace(/\/+$/, "");
    const cut = trimmed.lastIndexOf("/");
    return cut <= 0 ? "/" : trimmed.slice(0, cut);
  }

  function descend(path) {
    input.value = path;
    void start();
  }

  function render(data) {
    clear(out);
    const head = el("div", { class: "st-usage-head" }, [
      el("span", { class: "mono", text: data.path }),
      el("span", { class: "muted", text: ` 合计 ${bytesToHuman(data.totalBytes)} · ${data.entries.length} 项` }),
      data.path !== "/"
        ? el("button", {
            class: "btn",
            text: "↑ 上一级",
            onclick: () => descend(parentOf(data.path)),
          })
        : null,
    ]);

    out.append(head);
    if (data.note) out.append(el("p", { class: "muted st-note", text: data.note }));
    if (data.partial) {
      out.append(
        el("p", {
          class: "alert warn",
          text: "du 被超时中断：下面是已完成的部分，数字只是**下限**（不是全貌）。",
        }),
      );
    }

    if (!data.entries.length) {
      out.append(el("p", { class: "muted", text: "这个目录是空的（或全在别的文件系统上）。" }));
      return;
    }

    out.append(
      dataTable(
        ["名称", "占用", "占比", ""],
        data.entries.map((entry) => {
          const pct = data.totalBytes > 0 ? (entry.bytes / data.totalBytes) * 100 : 0;
          return {
            class: entry.isDir ? "st-row-dir" : "",
            cells: [
              el("td", {}, [
                el("span", { class: "st-kind", text: entry.isDir ? "▸ " : "· " }),
                el("span", { class: "mono", text: entry.name }),
              ]),
              bytesToHuman(entry.bytes),
              bar(pct),
              el(
                "td",
                { class: "row-actions" },
                entry.isDir
                  ? [
                      el("button", {
                        class: "btn",
                        text: "进入",
                        onclick: () => descend(entry.path),
                      }),
                    ]
                  : [],
              ),
            ],
          };
        }),
      ),
    );
  }

  async function start() {
    const path = input.value.trim();
    if (!path) {
      setStatus("请先填一个绝对路径", true);
      return;
    }
    clear(out);
    out.append(el("p", { class: "muted", text: "统计中…（不跨文件系统；大目录可能要几十秒）" }));
    setStatus("统计目录占用…");
    try {
      const data = await api(`/api/storage/usage?path=${encodeURIComponent(path)}&limit=100`);
      render(data);
      setStatus(`统计完成：${bytesToHuman(data.totalBytes)}${data.partial ? "（部分）" : ""}`);
    } catch (error) {
      clear(out);
      out.append(el("p", { class: "alert warn", text: `统计失败：${error.message}` }));
      setStatus("统计失败", true);
    }
  }

  const shortcuts = el(
    "div",
    { class: "st-shortcuts" },
    [
      { label: "主目录", path: home },
      { label: "/", path: "/" },
      { label: "/var/cache", path: "/var/cache" },
      { label: "/var/log", path: "/var/log" },
      { label: "/usr", path: "/usr" },
    ]
      .filter((item) => item.path)
      .map((item) =>
        el("button", {
          class: "btn st-btn-mini",
          text: item.label,
          onclick: () => descend(item.path),
        }),
      ),
  );

  const section = el("div", { class: "st-usage" }, [
    el("div", { class: "toolbar" }, [input, el("button", { class: "btn", text: "统计", onclick: start })]),
    shortcuts,
    el("p", {
      class: "muted st-note",
      text:
        "只统计**一层**（不进子目录），且**不跨文件系统**（`du -x`）—— 统计 / 时不会掉进 " +
        "挂载在下面的分区。一层之内文件和子目录都会列出，所以「目录里有个大文件」不会看漏。",
    }),
    out,
  ]);
  return { section, start };
}

export async function render(panel) {
  await loadStyle("/modules/storage.css");

  const [disks, mounts, fsInfo] = await Promise.all([
    api("/api/storage/disks"),
    api("/api/storage/mounts"),
    api("/api/fs/dirs").catch(() => null), // 只为拿"主目录"作为默认统计起点
  ]);

  const home = fsInfo?.home || "/";
  const rootMount = mounts.items.find((m) => m.target === "/");
  const stats = disks.stats;

  clear(panel);
  const usage = usageSection(home);
  panel.append(
    el("h2", { text: "存储" }),
    cards([
      { label: "磁盘", value: stats.disks, hint: `合计 ${bytesToHuman(stats.totalDiskBytes)}` },
      { label: "分区", value: stats.partitions, hint: `${mounts.real} 个真实挂载点` },
      {
        label: "未挂载分区",
        value: stats.unmountedCount,
        hint: `合计 ${bytesToHuman(stats.unmountedBytes)}`,
      },
      rootMount
        ? {
            label: "根分区",
            value: `${rootMount.usedPercent.toFixed(1)}%`,
            hint: `${bytesToHuman(rootMount.usedBytes)} / ${bytesToHuman(rootMount.totalBytes)} · 可用 ${bytesToHuman(rootMount.freeBytes)}`,
          }
        : { label: "根分区", value: "—" },
    ]),

    el("h2", { text: "块设备与分区" }),
    devicesSection(disks),

    el("h2", { text: "挂载点" }),
    mountsSection(mounts, rootMount),

    el("h2", { text: "谁在吃盘" }),
    usage.section,
  );

  // 默认就把主目录统计出来 —— 打开页面即可见到"谁在吃盘"，不用先猜一个路径。
  // 放到下一个宏任务：让 app.js 先把状态栏写成"就绪"，否则会被这里的状态盖掉。
  setTimeout(() => void usage.start(), 0);
}
