// packages 模块视图：已安装 / 可更新 / 孤儿·外部 / 搜索 / 依赖图。
import { api, el, clear, table, cards, setStatus, loadStyle } from "/lib.js";
import { MAX_PER_COLUMN, renderBackbone, renderForce, renderHubRanking, renderNeighborhood } from "./packages-graph.js";

const SUBTABS = [
  { id: "installed", title: "已安装" },
  { id: "updates", title: "可更新" },
  { id: "orphans", title: "孤儿 / 外部" },
  { id: "search", title: "搜索" },
  { id: "graph", title: "依赖图" },
];

export async function render(panel) {
  await loadStyle("/modules/packages.css");
  clear(panel);

  const subnav = el("div", { class: "subtabs" });
  for (const tab of SUBTABS) {
    subnav.append(el("button", { class: "subtab", "data-id": tab.id, text: tab.title }));
  }
  const host = el("div", { class: "subhost" });
  panel.append(subnav, host);

  const views = {
    installed: viewInstalled,
    updates: viewUpdates,
    orphans: viewOrphans,
    search: viewSearch,
    graph: viewGraph,
  };

  async function show(id) {
    for (const btn of subnav.querySelectorAll(".subtab")) {
      btn.classList.toggle("active", btn.dataset.id === id);
    }
    clear(host);
    host.append(el("p", { class: "muted", text: "加载中…" }));
    try {
      await views[id](host);
      setStatus("就绪");
    } catch (error) {
      clear(host);
      host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
      setStatus("出错", true);
    }
  }

  subnav.addEventListener("click", (event) => {
    const btn = event.target.closest(".subtab");
    if (btn && btn.dataset.id) show(btn.dataset.id);
  });

  show("installed");
}

async function viewInstalled(host) {
  const data = await api("/api/packages/installed");
  const filter = el("input", { class: "filter", type: "search", placeholder: "按名称过滤…" });
  const tableHost = el("div", { class: "table-host" });
  const draw = (q) => {
    const items = q
      ? data.items.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()))
      : data.items;
    clear(tableHost);
    tableHost.append(table(["包名", "版本"], items.map((p) => [p.name, p.version])));
  };
  filter.addEventListener("input", () => draw(filter.value));
  host.append(el("p", { class: "muted", text: `共 ${data.total} 个已安装包（只读）` }), filter, tableHost);
  draw("");
}

async function viewUpdates(host) {
  const data = await api("/api/packages/updates");
  host.append(el("p", { class: "muted", text: `数据源：${data.source}` }));
  host.append(
    data.updates.length === 0
      ? el("p", { class: "alert", text: "✅ 没有可更新项。" })
      : table(["包名", "当前", "可升级到"], data.updates.map((u) => [u.name, u.current, u.next])),
  );
}

async function viewOrphans(host) {
  const [orphans, foreign] = await Promise.all([
    api("/api/packages/orphans"),
    api("/api/packages/foreign"),
  ]);
  host.append(el("h2", { text: `孤儿包（${orphans.orphans.length}）` }));
  host.append(
    orphans.orphans.length
      ? table(["包名"], orphans.orphans.map((n) => [n]))
      : el("p", { class: "alert", text: "没有孤儿包。" }),
  );
  host.append(el("h2", { text: `外部包（${foreign.foreign.length}）` }));
  host.append(el("p", { class: "muted", text: "来自 AUR 或其他来源，pacman 无法从官方仓库直接管理。" }));
  host.append(
    foreign.foreign.length
      ? table(["包名"], foreign.foreign.map((n) => [n]))
      : el("p", { class: "alert", text: "没有外部包。" }),
  );
}

async function viewSearch(host) {
  const input = el("input", { class: "filter", type: "search", placeholder: "搜索仓库中的包（pacman -Ss）…" });
  const resultHost = el("div", { class: "table-host" });
  host.append(input, resultHost);
  resultHost.append(el("p", { class: "muted", text: "输入关键字开始搜索。" }));
  input.focus();

  let timer = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (!q) {
        clear(resultHost);
        resultHost.append(el("p", { class: "muted", text: "输入关键字开始搜索。" }));
        return;
      }
      setStatus(`搜索「${q}」…`);
      try {
        const data = await api(`/api/packages/search?q=${encodeURIComponent(q)}`);
        clear(resultHost);
        resultHost.append(
          data.items.length
            ? table(
                ["仓库", "包名", "版本", "状态", "描述"],
                data.items.map((p) => [
                  p.repo,
                  p.name,
                  p.version,
                  p.installed ? `已装 ${p.installed}` : "—",
                  p.description,
                ]),
              )
            : el("p", { class: "muted", text: "无匹配结果。" }),
        );
        setStatus(`找到 ${data.items.length} 个结果`);
      } catch (error) {
        setStatus(String(error?.message || error), true);
      }
    }, 300);
  });
}

/** 依赖图：可调参数的子图探索器 + 全系统概览（枢纽排行 / 骨架）。 */
async function viewGraph(host) {
  const [overview, installed] = await Promise.all([
    api("/api/packages/graph/overview"),
    api("/api/packages/installed"),
  ]);

  const topHub = overview.topRdeps[0];
  host.append(
    el("p", {
      class: "muted",
      text:
        `有向图：A → B 表示「A 依赖 B」（可有环）。已安装 ${overview.total} 个包、${overview.edges} 条依赖边` +
        (overview.unresolved ? `，另有 ${overview.unresolved} 个依赖 token 无法归位（已在图中略去）` : "") +
        "。整张图是毛线团，所以这里给一个**可调参数的子图探索器**：中心、方向、深度、" +
        "是否隐藏中心、最小连接数、节点上限都能改。",
    }),
    cards([
      { label: "已安装包", value: overview.total },
      { label: "依赖边", value: overview.edges },
      {
        label: "被依赖最多",
        value: topHub ? topHub.name : "-",
        hint: topHub ? `被 ${topHub.rdeps} 个包依赖` : "",
      },
      { label: "无人依赖的包", value: overview.noRdeps, hint: "顶层应用 / 叶子" },
    ]),
  );

  // --- 控件 ----------------------------------------------------------------
  host.append(el("h2", { text: "子图探索器" }));

  const rankHost = el("div", { class: "hubrank" });
  const input = el("input", {
    class: "filter",
    type: "search",
    list: "pkg-names",
    placeholder: "中心包名，例如 glibc…",
    value: topHub ? topHub.name : "",
  });
  const datalist = el(
    "datalist",
    { id: "pkg-names" },
    installed.items.map((pkg) => el("option", { value: pkg.name })),
  );
  const depthSel = el(
    "select",
    { class: "gselect", title: "展开层数" },
    [1, 2, 3].map((d) => el("option", { value: String(d), text: `深度 ${d}` })),
  );
  const dirSel = el("select", { class: "gselect", title: "沿哪个方向展开" }, [
    el("option", { value: "both", text: "双向（依赖 + 被依赖）" }),
    el("option", { value: "deps", text: "仅依赖（它需要的）" }),
    el("option", { value: "rdeps", text: "仅被依赖（谁需要它）" }),
  ]);
  const layoutSel = el("select", { class: "gselect", title: "布局方式" }, [
    el("option", { value: "auto", text: "布局：自动" }),
    el("option", { value: "layered", text: "布局：分层（有中心才好看）" }),
    el("option", { value: "force", text: "布局：力导向" }),
  ]);
  const minDegSel = el(
    "select",
    { class: "gselect", title: "只保留「子图内连接数 ≥ N」的节点，用于降噪" },
    Array.from({ length: 11 }, (_, i) =>
      el("option", { value: String(i), text: i === 0 ? "最小连接：不限" : `最小连接 ≥ ${i}` }),
    ),
  );
  const limitSel = el(
    "select",
    { class: "gselect", title: "节点数上限（按子图内连接数取前 N）" },
    [300, 800, 1500].map((n) => el("option", { value: String(n), text: `上限 ${n}` })),
  );
  const excludeBox = el("input", { type: "checkbox" });
  const excludeToggle = el(
    "label",
    { class: "toggle", title: "把中心也排除出节点集：只看其余节点**相互之间**的联系（诱导子图）" },
    [excludeBox, document.createTextNode("隐藏中心")],
  );
  const goBtn = el("button", { class: "btn primary", text: "查看" });
  const resetBtn = el("button", { class: "btn small", text: "重置缩放", title: "回到铺满视图" });
  const graphHost = el("div", { class: "graph-host" });
  const caption = el("p", { class: "muted" });
  const legend = el("div", { class: "legend" }, [
    legendKey("dep", "它依赖的"),
    legendKey("root", "当前中心"),
    legendKey("rdep", "依赖它的"),
    el("span", { class: "key" }, [document.createTextNode("箭头指向被依赖方")]),
  ]);

  // 预设：把"灵活"落到几个一眼能用的组合上
  const preset = (label, apply) =>
    el("button", { class: "btn small", type: "button", text: label, onclick: () => apply() });
  const presets = el("div", { class: "presets" }, [
    preset("双向邻域", () => {
      dirSel.value = "both";
      excludeBox.checked = false;
      minDegSel.value = "0";
      limitSel.value = "300";
      run(input.value);
    }),
    preset("仅依赖（不含中心）", () => {
      dirSel.value = "deps";
      excludeBox.checked = true;
      minDegSel.value = "0";
      limitSel.value = "1500";
      run(input.value);
    }),
    preset("仅被依赖（不含中心）", () => {
      dirSel.value = "rdeps";
      excludeBox.checked = true;
      minDegSel.value = "0";
      limitSel.value = "1500";
      run(input.value);
    }),
    preset("仅被依赖 · 只要高连接(≥3)", () => {
      dirSel.value = "rdeps";
      excludeBox.checked = true;
      minDegSel.value = "3";
      limitSel.value = "1500";
      run(input.value);
    }),
  ]);

  host.append(
    el("div", { class: "graph-layout" }, [
      el("div", { class: "graph-side" }, [
        el("div", { class: "muted", text: `被依赖最多的 ${overview.topRdeps.length} 个包（点一个作为中心）` }),
        rankHost,
      ]),
      el("div", { class: "graph-main" }, [
        el("div", { class: "graph-controls" }, [
          input,
          datalist,
          depthSel,
          dirSel,
          layoutSel,
          minDegSel,
          limitSel,
          excludeToggle,
          goBtn,
          resetBtn,
        ]),
        presets,
        legend,
        graphHost,
        caption,
      ]),
    ]),
  );

  renderHubRanking(rankHost, overview.topRdeps, (name) => run(name));

  let seq = 0;
  let controller = null;

  async function run(name) {
    const term = String(name ?? "").trim();
    if (!term) return;
    input.value = term;
    const mine = (seq += 1);
    setStatus(`加载 ${term} 的子图…`);
    const params = new URLSearchParams({
      name: term,
      depth: depthSel.value,
      direction: dirSel.value,
      minDegree: minDegSel.value,
      limit: limitSel.value,
    });
    if (excludeBox.checked) params.set("excludeRoot", "1");
    try {
      const data = await api(`/api/packages/graph?${params}`);
      if (mine !== seq) return;
      const mode =
        layoutSel.value === "auto"
          ? data.excludeRoot || data.nodes.length > 120
            ? "force"
            : "layered"
          : layoutSel.value;
      if (mode === "force") {
        controller = renderForce(graphHost, data, {
          onPick: (next) => run(next),
          weight: (node) => node.viewDegree ?? 0,
          labelCount: data.nodes.length > 300 ? 12 : 20,
          emptyText: "该条件下没有节点（试试把「最小连接」调小，或取消「隐藏中心」）。",
        });
      } else {
        renderNeighborhood(graphHost, data, (next) => run(next));
        controller = null;
      }
      caption.textContent = describeSubgraph(data, mode);
      setStatus("就绪");
    } catch (error) {
      if (mine !== seq) return;
      clear(graphHost);
      graphHost.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
      caption.textContent = "";
      setStatus("出错", true);
    }
  }

  goBtn.addEventListener("click", () => run(input.value));
  resetBtn.addEventListener("click", () => controller?.reset());
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") run(input.value);
  });
  for (const control of [depthSel, dirSel, layoutSel, minDegSel, limitSel]) {
    control.addEventListener("change", () => run(input.value));
  }
  excludeBox.addEventListener("change", () => run(input.value));

  // --- 全系统骨架 ---------------------------------------------------------
  host.append(el("h2", { text: "全系统骨架" }));
  host.append(
    el("p", {
      class: "muted",
      text: `被依赖最多的 ${overview.backbone.nodes.length} 个包及其相互依赖（圆越大、越红＝被越多包依赖）。可滚轮缩放、拖拽平移；点击节点跳到它的子图。`,
    }),
  );
  const backboneHost = el("div", { class: "graph-host backbone" });
  host.append(backboneHost);
  const backboneController = renderBackbone(backboneHost, overview.backbone, (name) => {
    run(name);
    graphHost.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  backboneHost.addEventListener("dblclick", () => backboneController.reset());

  run(input.value);
}

/** 子图说明行：把当前生效的旋钮都写出来，避免"看到的图"与"以为的参数"不符。 */
function describeSubgraph(data, mode) {
  const bits = [
    `${data.root}：${data.nodes.length} 个节点、${data.edges.length} 条边`,
    data.excludeRoot ? "已隐藏中心" : "含中心",
  ];
  if (data.minDegree > 0) bits.push(`最小连接 ≥ ${data.minDegree}（筛掉 ${data.filtered}）`);
  if (data.truncated) bits.push(`已达上限 ${data.nodes.length}，已截断`);
  bits.push(
    mode === "force"
      ? "力导向：滚轮缩放 / 拖拽平移，点节点换中心"
      : `分层：单列最多 ${MAX_PER_COLUMN} 个，点节点换中心`,
  );
  return bits.join(" · ");
}

function legendKey(className, text) {
  return el("span", { class: "key" }, [
    el("i", { class: `swatch ${className}` }),
    document.createTextNode(text),
  ]);
}
