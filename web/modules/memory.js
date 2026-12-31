// memory 模块视图：内存检查（meminfo 细分 / PSI 压力 / Swap / Top 进程 / 历史曲线）。
import { api, el, clear, cards, table, bytesToHuman, setStatus, loadStyle } from "/lib.js";

function fmtPercent(n) {
  return `${(Number(n) || 0).toFixed(1)}%`;
}

function mib(bytes) {
  return bytesToHuman(bytes);
}

function fmtTime(ms) {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

function pressureLabel(p) {
  return p === "high" ? "高" : p === "warn" ? "偏高" : "正常";
}

export async function render(panel) {
  await loadStyle("/modules/memory.css");
  setStatus("加载中…");
  const [facts, history] = await Promise.all([
    api("/api/memory/facts?top=20"),
    api("/api/memory/history?hours=24&maxPoints=240"),
  ]);
  clear(panel);
  setStatus("就绪");

  const psi = facts.psi;
  panel.append(
    cards([
      {
        label: "内存使用率",
        value: fmtPercent(facts.usedPercent),
        hint: `已用 ${mib(facts.usedBytes)} / 共 ${mib(facts.totalBytes)}`,
      },
      { label: "可用", value: mib(facts.availableBytes), hint: `空闲 ${mib(facts.freeBytes)}` },
      { label: "缓存（Cached+SReclaim）", value: mib(facts.cachedBytes), hint: `Buffers ${mib(facts.buffersBytes)}` },
      {
        label: "Swap",
        value: facts.swapTotalBytes ? fmtPercent(facts.swapUsedPercent) : "未启用",
        hint: facts.swapTotalBytes ? `已用 ${mib(facts.swapUsedBytes)} / ${mib(facts.swapTotalBytes)}` : "无 swap",
      },
      {
        label: "PSI 内存压力 some",
        value: psi ? `${psi.some.avg10.toFixed(2)} / ${psi.some.avg60.toFixed(2)}` : "不可用",
        hint: psi ? "avg10 / avg60（%）" : "内核未提供 /proc/pressure/memory",
      },
      {
        label: "PSI full",
        value: psi ? `${psi.full.avg10.toFixed(2)} / ${psi.full.avg60.toFixed(2)}` : "-",
        hint: "所有任务同时停顿",
      },
    ]),
  );

  const level = facts.pressure;
  panel.append(
    el("div", { class: `alert mem-pressure mem-pressure-${level}` }, [
      el("strong", { text: `内存压力：${pressureLabel(level)}` }),
      el("span", {
        text:
          level === "ok"
            ? "  当前内存使用与 PSI 压力均在正常范围。"
            : `  使用率 ${fmtPercent(facts.usedPercent)}${psi ? `，PSI some avg10 ${psi.some.avg10.toFixed(2)}%` : ""}；建议查看下方 Top 进程与历史曲线。`,
      }),
    ]),
  );

  // 使用率条
  const bar = el("div", { class: "mem-bar" });
  bar.append(el("span", { class: "mem-bar-used", style: `width:${Math.min(100, facts.usedPercent).toFixed(1)}%` }));
  panel.append(
    el("h2", { text: "总览" }),
    bar,
    el("p", {
      class: "muted",
      text: `已用 ${fmtPercent(facts.usedPercent)}（总量−可用）· 可用 ${fmtPercent((facts.availableBytes / facts.totalBytes) * 100)} · 采样于 ${fmtTime(Date.now())}`,
    }),
  );

  // 明细
  const detailRows = [
    ["MemTotal", mib(facts.totalBytes)],
    ["MemFree", mib(facts.freeBytes)],
    ["MemAvailable", mib(facts.availableBytes)],
    ["Buffers", mib(facts.buffersBytes)],
    ["Cached", mib(facts.cachedBytes)],
    ["Shmem", mib(facts.shmemBytes)],
    ["Slab", mib(facts.slabBytes)],
    ["PageTables", mib(facts.pageTablesBytes)],
    ["KernelStack", mib(facts.kernelStackBytes)],
    ["Dirty / Writeback", `${mib(facts.dirtyBytes)} / ${mib(facts.writebackBytes)}`],
    ["CommitLimit / Committed_AS", `${mib(facts.commitLimitBytes)} / ${mib(facts.committedAsBytes)}`],
    ["SwapTotal / SwapFree", `${mib(facts.swapTotalBytes)} / ${mib(facts.swapFreeBytes)}`],
    [
      "HugePages",
      facts.hugePagesTotal > 0
        ? `总计 ${facts.hugePagesTotal}，空闲 ${facts.hugePagesFree}（页大小 ${mib(facts.hugePagesSizeBytes)}）`
        : "未配置",
    ],
  ];
  if (psi) {
    detailRows.push([
      "PSI some avg10/60/300 (total)",
      `${psi.some.avg10.toFixed(2)} / ${psi.some.avg60.toFixed(2)} / ${psi.some.avg300.toFixed(2)}（${(psi.some.totalUs / 1e6).toFixed(1)} s）`,
    ]);
    detailRows.push([
      "PSI full avg10/60/300 (total)",
      `${psi.full.avg10.toFixed(2)} / ${psi.full.avg60.toFixed(2)} / ${psi.full.avg300.toFixed(2)}（${(psi.full.totalUs / 1e6).toFixed(1)} s）`,
    ]);
  }
  panel.append(el("h2", { text: "meminfo 明细" }), table(["项目", "值"], detailRows));

  // 历史曲线（近 24h 使用率）
  panel.append(el("h2", { text: `内存使用率历史（近 ${history.hours} 小时）` }));
  const points = history.points || [];
  if (points.length === 0) {
    panel.append(el("p", { class: "muted", text: "还没有历史采样（等待下一轮采样后出现）。" }));
  } else {
    panel.append(renderChart(points));
    panel.append(
      el("p", {
        class: "muted",
        text: `平均 ${fmtPercent(history.stats.avgUsedPercent)} · 最高 ${fmtPercent(history.stats.maxUsedPercent)} · 最低可用 ${mib(history.stats.minAvailableBytes)} · Swap 最高 ${fmtPercent(history.stats.maxSwapUsedPercent)} · 压力事件 ${history.pressureEvents.length} 个`,
      }),
    );
    if (history.pressureEvents.length) {
      panel.append(
        table(
          ["时间（压力时段）", "最高使用率", "PSI some avg10 最高"],
          history.pressureEvents.map((e) => [fmtTime(e.t), fmtPercent(e.usedPercentMax), e.psiSome10Max == null ? "-" : `${e.psiSome10Max.toFixed(2)}%`]),
        ),
      );
    }
  }

  // Top 进程
  panel.append(el("h2", { text: "Top 进程（按 RSS）" }));
  const rows = (facts.topProcesses || []).map((p) => [
    p.pid,
    p.name,
    p.user ?? "-",
    mib(p.rssBytes),
    mib(p.vszBytes),
    fmtPercent(p.memPercent),
    p.command.length > 80 ? `${p.command.slice(0, 80)}…` : p.command,
  ]);
  panel.append(rows.length ? table(["PID", "名称", "用户", "RSS", "VSZ", "占比", "命令"], rows) : el("p", { class: "muted", text: "没有进程数据。" }));
}

function renderChart(points) {
  const W = 640;
  const H = 150;
  const padL = 34;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const spanT = Math.max(1, t1 - t0);
  const x = (t) => padL + ((t - t0) / spanT) * (W - padL - padR);
  const y = (pct) => padT + (1 - Math.min(100, Math.max(0, pct)) / 100) * (H - padT - padB);
  const line = points.map((p) => `${x(p.t).toFixed(1)},${y(p.usedPercentAvg).toFixed(1)}`).join(" ");
  const area = `${padL},${y(0).toFixed(1)} ${line} ${x(t1).toFixed(1)},${y(0).toFixed(1)}`;
  const peakLine = points.map((p) => `${x(p.t).toFixed(1)},${y(p.usedPercentMax).toFixed(1)}`).join(" ");
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "mem-chart");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "内存使用率历史曲线");
  function add(tag, attrs, text) {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
    if (text != null) n.textContent = text;
    svg.append(n);
    return n;
  }
  for (const pct of [0, 50, 90, 100]) {
    add("line", { x1: padL, x2: W - padR, y1: y(pct), y2: y(pct), class: pct === 90 ? "mem-grid-danger" : "mem-grid" });
    add("text", { x: padL - 4, y: y(pct) + 3, "text-anchor": "end", class: "mem-axis" }, `${pct}%`);
  }
  add("polygon", { points: area, class: "mem-area" });
  add("polyline", { points: line, class: "mem-line" });
  add("polyline", { points: peakLine, class: "mem-line-peak" });
  add("text", { x: padL, y: H - 4, class: "mem-axis" }, new Date(t0).toLocaleTimeString().slice(0, 5));
  add("text", { x: W - padR, y: H - 4, "text-anchor": "end", class: "mem-axis" }, new Date(t1).toLocaleTimeString().slice(0, 5));
  const wrap = el("div", { class: "mem-chart-wrap" });
  wrap.append(svg);
  wrap.append(
    el("div", { class: "mem-legend" }, [
      el("span", { class: "mem-legend-line avg" }),
      el("span", { text: "平均使用率" }),
      el("span", { class: "mem-legend-line peak" }),
      el("span", { text: "峰值" }),
    ]),
  );
  return wrap;
}
