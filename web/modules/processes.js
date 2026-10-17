// processes 模块视图：本机进程（只读观察）。
//
// 数据源：/api/processes/list（一次拿全量，前端排序 / 筛选 / 组树）
//         /api/processes/item?pid=…（按需取单进程详情）
//
// 布局：**左列表 / 右详情**（master–detail）。两栏各自内部滚动，整屏不跳动——
// 点一个进程，详情就地出现在右边，不需要滚到页面底部。
// 左侧可在「列表」（排序 + 筛选）与「进程树」（父子关系）之间切换。
//
// 通用原语（.btn/.toolbar/.grid/.cards/.alert/.muted）来自 /styles.css；
// 本模块专用类自带在 /modules/processes.css。
import { api, el, clear, cards, bytesToHuman, loadStyle, setStatus } from "/lib.js";

const REFRESH_MS = 3000;

/** 已运行时长 → 人话。 */
function formatElapsed(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} 秒`;
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  return `${mins} 分`;
}

function stateChip(state, label) {
  const level = state === "R" ? "run" : state === "Z" ? "bad" : state === "D" ? "warn" : "idle";
  return el("span", { class: `pr-chip pr-chip-${level}`, text: label });
}

/** 一行显示命令，过长交给 CSS 省略号。 */
function commandCell(item) {
  return el("td", {}, [
    el("span", { class: "pr-cmd mono", text: item.command, title: item.command }),
  ]);
}

function pctCell(value, level) {
  const v = Number.isFinite(value) ? value : 0;
  return el("td", { class: `pr-num ${level ? `pr-${level}` : ""}`, text: v.toFixed(1) });
}

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

function listTable(items, onPick, selectedPid) {
  const rows = items.map((item) =>
    el(
      "tr",
      {
        class: `pr-row${item.pid === selectedPid ? " pr-row-selected" : ""}${
          item.kernelThread ? " pr-kernel" : ""
        }`,
        onclick: () => onPick(item.pid),
      },
      [
        el("td", { class: "mono pr-num", text: item.pid }),
        el("td", { class: "mono muted pr-num", text: item.ppid }),
        el("td", { text: item.user ?? `uid:${item.uid}` }),
        el("td", {}, [stateChip(item.state, item.stateLabel)]),
        pctCell(item.cpuPercent, item.cpuPercent >= 10 ? "hot" : ""),
        pctCell(item.memPercent, item.memPercent >= 10 ? "hot" : ""),
        el("td", { class: "pr-num", text: bytesToHuman(item.rssBytes) }),
        el("td", { class: "pr-num", text: item.threads }),
        el("td", { class: "muted", text: formatElapsed(item.elapsedSec) }),
        commandCell(item),
      ],
    ),
  );

  return el("table", { class: "grid pr-table" }, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", { text: "PID" }),
        el("th", { text: "PPID" }),
        el("th", { text: "用户" }),
        el("th", { text: "状态" }),
        el("th", { text: "CPU%" }),
        el("th", { text: "内存%" }),
        el("th", { text: "RSS" }),
        el("th", { text: "线程" }),
        el("th", { text: "已运行" }),
        el("th", { text: "命令" }),
      ]),
    ]),
    el("tbody", {}, rows),
  ]);
}

// ---------------------------------------------------------------------------
// 进程树
// ---------------------------------------------------------------------------

function buildTree(items) {
  const byPid = new Map(items.map((item) => [item.pid, item]));
  const children = new Map();
  for (const item of items) {
    const list = children.get(item.ppid) ?? [];
    list.push(item);
    children.set(item.ppid, list);
  }
  const roots = items.filter((item) => !byPid.has(item.ppid) || item.ppid === item.pid);
  for (const list of children.values()) list.sort((a, b) => a.pid - b.pid);
  roots.sort((a, b) => a.pid - b.pid);
  return { byPid, children, roots };
}

/** 过滤对树也生效：留下"自己命中或有后代命中"的节点。 */
function pruneTree(roots, children, matches) {
  const keep = new Map();
  const visit = (item) => {
    let any = matches(item);
    for (const child of children.get(item.pid) ?? []) {
      if (visit(child)) any = true;
    }
    keep.set(item.pid, any);
    return any;
  };
  const kept = roots.filter((item) => visit(item));
  return { roots: kept, keep };
}

function treeNode(item, children, keep, depth, onPick, selectedPid) {
  const kids = (children.get(item.pid) ?? []).filter((child) => keep.get(child.pid));
  const open = depth === 0;
  const node = el("div", { class: "pr-node" });
  const head = el(
    "div",
    {
      class: `pr-tree-row${item.pid === selectedPid ? " pr-row-selected" : ""}${
        item.kernelThread ? " pr-kernel" : ""
      }`,
    },
    [
      kids.length
        ? el("button", {
            class: "pr-caret",
            text: open ? "▾" : "▸",
            title: "展开 / 折叠",
            onclick: (event) => {
              event.stopPropagation();
              const list = node.querySelector(".pr-children");
              const collapsed = list.classList.toggle("pr-collapsed");
              event.target.textContent = collapsed ? "▸" : "▾";
            },
          })
        : el("span", { class: "pr-caret pr-caret-leaf", text: "·" }),
      el("span", { class: "mono pr-tree-name", text: item.name }),
      el("span", { class: "muted mono", text: String(item.pid) }),
      stateChip(item.state, item.stateLabel),
      el("span", { class: "pr-tree-cmd muted mono", text: item.command, title: item.command }),
      el("span", {
        class: "pr-tree-meta muted",
        text: `${item.cpuPercent.toFixed(1)}% · ${bytesToHuman(item.rssBytes)}`,
      }),
    ],
  );
  head.addEventListener("click", () => onPick(item.pid));
  node.append(head);

  if (kids.length) {
    node.append(
      el(
        "div",
        { class: `pr-children${open ? "" : " pr-collapsed"}` },
        kids.map((child) => treeNode(child, children, keep, depth + 1, onPick, selectedPid)),
      ),
    );
  }
  return node;
}

function treeView(items, onPick, selectedPid, matches) {
  const { roots, children } = buildTree(items);
  const { roots: keptRoots, keep } = pruneTree(roots, children, matches);
  if (!keptRoots.length) return el("p", { class: "muted", text: "没有匹配的进程。" });
  return el(
    "div",
    { class: "pr-tree" },
    keptRoots.map((root) => treeNode(root, children, keep, 0, onPick, selectedPid)),
  );
}

// ---------------------------------------------------------------------------
// 单进程详情（右栏）
// ---------------------------------------------------------------------------

function relatedRow(item, onPick) {
  return el("div", { class: "pr-related-row" }, [
    el("button", { class: "pr-link mono", text: `${item.pid}`, onclick: () => onPick(item.pid) }),
    el("span", { class: "pr-related-name", text: item.name }),
    el("span", { class: "pr-related-cmd muted mono", text: item.command, title: item.command }),
  ]);
}

function detailCard(detail, onPick, onClose) {
  const { item } = detail;
  const rows = [
    ["PID / PPID", `${item.pid} / ${item.ppid}`, true],
    // 已知特殊进程（PID 1 systemd / PID 2 kthreadd）给一段说明；值不套等宽字体
    ...(item.desc ? [["说明", item.desc, false]] : []),
    ["用户", item.user ? `${item.user} (uid ${item.uid})` : `uid ${item.uid}`, true],
    ["状态", `${item.stateLabel} (${item.state})`, true],
    ["CPU（生命周期平均）", `${item.cpuPercent.toFixed(2)}%`, true],
    ["内存", `${bytesToHuman(item.rssBytes)}（${item.memPercent.toFixed(2)}% 物理内存）`, true],
    ["虚拟内存 (VSZ)", bytesToHuman(item.vszBytes), true],
    ["线程数", String(item.threads), true],
    ["启动时间", new Date(item.startedAtMs).toLocaleString(), true],
    ["已运行", formatElapsed(item.elapsedSec), true],
  ];

  return el("div", { class: "pr-detail" }, [
    el("div", { class: "pr-detail-head" }, [
      el("h3", { class: "pr-detail-title", text: item.name }),
      el("span", { class: "pr-detail-pid mono muted", text: `PID ${item.pid}` }),
      el("span", { class: "pr-spacer" }),
      el("button", { class: "btn", text: "关闭", onclick: onClose }),
    ]),
    el(
      "dl",
      { class: "pr-detail-grid" },
      rows
        .map(([label, value, mono = true]) => [
          el("dt", { text: label }),
          el("dd", { class: mono ? "mono" : "pr-desc", text: value }),
        ])
        .flat(),
    ),
    el("p", { class: "pr-detail-label", text: "命令行" }),
    el("pre", { class: "pr-pre", text: item.cmdline || "（无命令行 —— 内核线程，或已退出）" }),
    item.cwd ? el("p", { class: "pr-detail-label", text: "工作目录" }) : null,
    item.cwd ? el("pre", { class: "pr-pre", text: item.cwd }) : null,
    item.exe ? el("p", { class: "pr-detail-label", text: "可执行文件" }) : null,
    item.exe ? el("pre", { class: "pr-pre", text: item.exe }) : null,
    detail.ports.length ? el("p", { class: "pr-detail-label", text: "正在监听" }) : null,
    detail.ports.length
      ? el(
          "div",
          { class: "pr-ports" },
          detail.ports.map((port) =>
            el("span", {
              class: "pr-port",
              text: `${port.protocol}/${port.port} ${port.scope ?? ""}`.trim(),
            }),
          ),
        )
      : null,
    detail.ancestry.length ? el("p", { class: "pr-detail-label", text: "祖先（谁起了它）" }) : null,
    detail.ancestry.length
      ? el("div", { class: "pr-related" }, detail.ancestry.map((r) => relatedRow(r, onPick)))
      : null,
    detail.children.length
      ? el("p", { class: "pr-detail-label", text: `子进程（${detail.children.length}）` })
      : null,
    detail.children.length
      ? el("div", { class: "pr-related" }, detail.children.map((r) => relatedRow(r, onPick)))
      : null,
  ]);
}

const DETAIL_PLACEHOLDER = "选一个进程，详情显示在这里（左侧点任意一行）。";

// ---------------------------------------------------------------------------
// 视图主体
// ---------------------------------------------------------------------------

// 上一次 render 的清理钩子（切走再回来时，先撤掉旧的 resize 监听与定时器）。
let activeCleanup = null;

export async function render(panel) {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  await loadStyle("/modules/processes.css");

  const state = {
    data: null,
    view: "list",
    sortKey: "cpu",
    query: "",
    userFilter: "",
    hideKernel: false,
    onlyMine: false,
    selectedPid: null,
    timer: null,
  };

  const cardsEl = el("div");
  const countEl = el("p", { class: "muted pr-note pr-count" });
  const listPane = el("div", { class: "pr-list-pane" });
  const detailPane = el("div", { class: "pr-detail-pane" });

  // --- 左列表 / 右详情：右栏宽度可拖动调整（把手叠在两栏间隙上） ---
  const layout = el("div", { class: "pr-layout" });
  const resizeHandle = el("div", {
    class: "pr-resize",
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": "拖动调整详情栏宽度（双击复位，← → 微调）",
    title: "拖动调整宽度 · 双击复位",
    tabindex: "0",
  });

  const WIDTH_KEY = "sysmgr.processes.detailWidth";
  const WIDTH_DEFAULT = 380;
  const WIDTH_MIN = 260;
  const WIDTH_MAX = 760;
  const LEFT_MIN = 340; // 左栏至少留这么宽
  const COL_GAP = 16; // 与 CSS 的 gap 一致，用于钳制

  function readWidth() {
    try {
      const value = Number(localStorage.getItem(WIDTH_KEY));
      return Number.isFinite(value) && value > 0 ? value : WIDTH_DEFAULT;
    } catch {
      return WIDTH_DEFAULT; // localStorage 不可用时用默认值
    }
  }
  let detailWidth = readWidth();

  /** 写入 CSS 变量，并按容器宽度 / 上下限钳制（不挤扁左栏、不超过上限）。 */
  function applyWidth() {
    const total = layout.getBoundingClientRect().width || layout.clientWidth || 0;
    const max = Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, total - LEFT_MIN - COL_GAP));
    detailWidth = Math.max(WIDTH_MIN, Math.min(detailWidth, max));
    layout.style.setProperty("--pr-detail-w", `${detailWidth}px`);
  }
  function saveWidth() {
    try {
      localStorage.setItem(WIDTH_KEY, String(Math.round(detailWidth)));
    } catch {
      /* 隐私模式等场景：存不了就算了，本次会话内仍然生效 */
    }
  }

  let resizing = false;
  function onResizeDown(event) {
    resizing = true;
    resizeHandle.setPointerCapture?.(event.pointerId);
    document.body.classList.add("pr-resizing");
    event.preventDefault();
  }
  function onResizeMove(event) {
    if (!resizing) return;
    // 右栏宽度 = 容器右边缘到指针的距离
    detailWidth = layout.getBoundingClientRect().right - event.clientX;
    applyWidth();
  }
  function onResizeUp(event) {
    if (!resizing) return;
    resizing = false;
    resizeHandle.releasePointerCapture?.(event.pointerId);
    document.body.classList.remove("pr-resizing");
    saveWidth();
  }
  resizeHandle.addEventListener("pointerdown", onResizeDown);
  resizeHandle.addEventListener("pointermove", onResizeMove);
  resizeHandle.addEventListener("pointerup", onResizeUp);
  resizeHandle.addEventListener("pointercancel", onResizeUp);
  resizeHandle.addEventListener("dblclick", () => {
    detailWidth = WIDTH_DEFAULT;
    applyWidth();
    saveWidth();
  });
  resizeHandle.addEventListener("keydown", (event) => {
    const STEP = 24;
    if (event.key === "ArrowLeft") detailWidth += STEP;
    else if (event.key === "ArrowRight") detailWidth -= STEP;
    else if (event.key === "Home") detailWidth = WIDTH_DEFAULT;
    else return;
    event.preventDefault();
    applyWidth();
    saveWidth();
  });

  function matches(item) {
    if (state.hideKernel && item.kernelThread) return false;
    if (state.onlyMine && item.uid !== state.data.host.selfUid) return false;
    if (state.userFilter !== "" && String(item.uid) !== state.userFilter) return false;
    const q = state.query.trim().toLowerCase();
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.command.toLowerCase().includes(q) ||
      String(item.pid) === q ||
      (item.user ?? "").toLowerCase().includes(q)
    );
  }

  function sorted(items) {
    const out = [...items];
    switch (state.sortKey) {
      case "mem":
        out.sort((a, b) => b.rssBytes - a.rssBytes || a.pid - b.pid);
        break;
      case "pid":
        out.sort((a, b) => a.pid - b.pid);
        break;
      case "name":
        out.sort((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid);
        break;
      case "start":
        out.sort((a, b) => b.startedAtMs - a.startedAtMs);
        break;
      default:
        out.sort((a, b) => b.cpuPercent - a.cpuPercent || a.pid - b.pid);
    }
    return out;
  }

  function resetDetail() {
    clear(detailPane);
    detailPane.append(el("p", { class: "pr-placeholder", text: DETAIL_PLACEHOLDER }));
  }

  async function showDetail(pid) {
    state.selectedPid = pid;
    drawContent(); // 只更新左侧选中高亮
    clear(detailPane);
    detailPane.append(el("p", { class: "muted", text: `读取进程 ${pid} 详情…` }));
    try {
      const detail = await api(`/api/processes/item?pid=${pid}`);
      // 用户可能在等待期间点了别的进程 —— 只渲染最新的那个。
      if (state.selectedPid !== pid) return;
      clear(detailPane);
      detailPane.append(
        detailCard(
          detail,
          (next) => void showDetail(next),
          () => {
            state.selectedPid = null;
            resetDetail();
            drawContent();
          },
        ),
      );
    } catch (error) {
      if (state.selectedPid !== pid) return;
      clear(detailPane);
      detailPane.append(el("p", { class: "alert warn", text: `读取详情失败：${error.message}` }));
    }
  }

  function drawContent() {
    drawCards();
    if (!state.data) return;
    const items = state.data.items.filter(matches);
    countEl.textContent = `显示 ${items.length} / ${state.data.items.length} 个进程${
      state.view === "tree" ? "（树）" : ""
    }`;
    clear(listPane);
    if (state.view === "tree") {
      listPane.append(treeView(items, (pid) => void showDetail(pid), state.selectedPid, matches));
    } else {
      listPane.append(listTable(sorted(items), (pid) => void showDetail(pid), state.selectedPid));
    }
  }

  function drawCards() {
    clear(cardsEl);
    if (!state.data) return;
    const { stats, host, topCpu, topMem } = state.data;
    const load = host.loadAvg.map((n) => n.toFixed(2)).join(" / ");
    cardsEl.append(
      cards([
        { label: "进程", value: stats.total, hint: `${stats.running} 运行 · ${stats.sleeping} 睡眠` },
        {
          label: "内核线程",
          value: stats.kernelThreads,
          hint: `${stats.zombie} 僵尸 · ${stats.uninterruptible} 不可中断`,
        },
        { label: "用户", value: stats.users, hint: `${host.cpus} 核 · 负载 ${load}` },
        topCpu
          ? { label: "最吃 CPU", value: `${topCpu.value.toFixed(1)}%`, hint: `${topCpu.name} (${topCpu.pid})` }
          : { label: "最吃 CPU", value: "—", hint: "此刻都很闲" },
        topMem
          ? { label: "最占内存", value: bytesToHuman(topMem.value), hint: `${topMem.name} (${topMem.pid})` }
          : { label: "最占内存", value: "—" },
      ]),
    );
  }

  /** 两栏高度自适应：填满视口余下空间，各自内部滚动 —— 整屏不跳动。 */
  function fit() {
    const top = listPane.getBoundingClientRect().top;
    const avail = Math.max(300, window.innerHeight - top - 16);
    listPane.style.maxHeight = `${avail}px`;
    detailPane.style.maxHeight = `${avail}px`;
    applyWidth(); // 窗口变窄时顺手把右栏宽度重新钳制，别挤扁左栏
  }

  // --- 工具栏 ---
  const searchInput = el("input", {
    class: "pr-input",
    type: "search",
    placeholder: "搜 PID / 名称 / 命令行 / 用户",
    spellcheck: "false",
  });
  searchInput.addEventListener("input", () => {
    state.query = searchInput.value;
    drawContent();
  });

  const userSelect = el("select", { class: "pr-select" });
  userSelect.addEventListener("change", () => {
    state.userFilter = userSelect.value;
    drawContent();
  });

  const sortSelect = el("select", { class: "pr-select" });
  for (const [value, label] of [
    ["cpu", "CPU 降序"],
    ["mem", "内存降序"],
    ["pid", "PID"],
    ["name", "名称"],
    ["start", "启动时间"],
  ]) {
    sortSelect.append(el("option", { value, text: label }));
  }
  sortSelect.addEventListener("change", () => {
    state.sortKey = sortSelect.value;
    drawContent();
  });

  const hideKernel = el("input", { type: "checkbox", id: "pr-hide-kernel" });
  hideKernel.addEventListener("change", () => {
    state.hideKernel = hideKernel.checked;
    drawContent();
  });

  const onlyMine = el("input", { type: "checkbox", id: "pr-only-mine" });
  onlyMine.addEventListener("change", () => {
    state.onlyMine = onlyMine.checked;
    drawContent();
  });

  const viewList = el("button", { class: "btn pr-view active", text: "列表" });
  const viewTree = el("button", { class: "btn pr-view", text: "进程树" });
  function setView(view) {
    state.view = view;
    viewList.classList.toggle("active", view === "list");
    viewTree.classList.toggle("active", view === "tree");
    drawContent();
  }
  viewList.addEventListener("click", () => setView("list"));
  viewTree.addEventListener("click", () => setView("tree"));

  const refreshBtn = el("button", { class: "btn", text: "刷新" });
  refreshBtn.addEventListener("click", () => void load(true));

  const autoRefresh = el("input", { type: "checkbox", id: "pr-auto-refresh" });
  autoRefresh.addEventListener("change", () => {
    if (autoRefresh.checked) startTimer();
    else stopTimer();
  });

  const toolbar = el("div", { class: "toolbar pr-toolbar" }, [
    searchInput,
    userSelect,
    sortSelect,
    el("label", { class: "pr-toggle", for: "pr-hide-kernel" }, [
      hideKernel,
      el("span", { text: " 隐藏内核线程" }),
    ]),
    el("label", { class: "pr-toggle", for: "pr-only-mine" }, [
      onlyMine,
      el("span", { text: " 只看我的" }),
    ]),
    el("span", { class: "pr-spacer" }),
    el("span", { class: "pr-views" }, [viewList, viewTree]),
    refreshBtn,
    el("label", { class: "pr-toggle", for: "pr-auto-refresh" }, [
      autoRefresh,
      el("span", { text: " 自动刷新(3s)" }),
    ]),
  ]);

  function fillUsers() {
    const current = userSelect.value;
    clear(userSelect);
    userSelect.append(el("option", { value: "", text: "全部用户" }));
    const users = new Map();
    for (const item of state.data.items) users.set(item.uid, item.user ?? `uid:${item.uid}`);
    for (const [uid, name] of [...users.entries()].sort((a, b) =>
      String(a[1]).localeCompare(String(b[1])),
    )) {
      userSelect.append(el("option", { value: String(uid), text: `${name} (${uid})` }));
    }
    userSelect.value = current;
  }

  function startTimer() {
    stopTimer();
    state.timer = setInterval(() => {
      if (!panel.isConnected) {
        stopTimer();
        return;
      }
      if (document.hidden) return;
      void load(false);
    }, REFRESH_MS);
  }
  function stopTimer() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
  }

  async function load(showStatus) {
    if (showStatus) setStatus("读取进程…");
    try {
      const data = await api("/api/processes/list");
      state.data = data;
      fillUsers();
      if (state.selectedPid !== null && !data.items.some((i) => i.pid === state.selectedPid)) {
        state.selectedPid = null;
        resetDetail();
      }
      drawContent();
      fit();
      if (showStatus) setStatus(`就绪 · ${data.stats.total} 个进程`);
    } catch (error) {
      setStatus("读取进程失败", true);
      clear(listPane);
      listPane.append(el("p", { class: "alert warn", text: `读取进程失败：${error.message}` }));
    }
  }

  clear(panel);
  panel.append(
    el("h2", { text: "进程" }),
    cardsEl,
    el("p", {
      class: "muted pr-note",
      text:
        "只读观察：不结束、不暂停、不发信号。CPU% 是**生命周期平均**（同 ps 的默认口径），" +
        "不是瞬时值。数据源为 /proc，每次打开 / 刷新都现读。",
    }),
    toolbar,
    layout,
  );
  layout.append(resizeHandle, el("div", { class: "pr-list-col" }, [countEl, listPane]), detailPane);

  const onResize = () => fit();
  window.addEventListener("resize", onResize);
  activeCleanup = () => {
    window.removeEventListener("resize", onResize);
    stopTimer();
    document.body.classList.remove("pr-resizing");
  };

  resetDetail();
  await load(true);
}
