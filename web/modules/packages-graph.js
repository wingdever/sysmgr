// packages 模块的依赖图渲染（视图层）。
// 纯手写 SVG，零依赖；只用 /lib.js 的 el 与共享样式。
//
// 两种布局：
//   * 分层（renderNeighborhood）：**带中心**时用。左列＝它依赖的，中＝中心，
//     右列＝依赖它的；按 BFS 深度分列，点任一节点即以它为新中心。语义清晰。
//   * 力导向（renderForce）：**排除中心**（诱导子图）、或节点很多时用。没有"侧别"
//     可言时，力导向才看得出簇。大图用 Barnes-Hut 四叉树把斥力从 O(n²) 降到 O(n log n)，
//     并支持滚轮缩放 / 拖拽平移。
import { el } from "/lib.js";

const NS = "http://www.w3.org/2000/svg";
const BOX_H = 22;
const GAP_Y = 12;
const COL_W = 190;
/** 分层布局里单列最多画多少个节点（其余收进"还有 N 个"提示，避免长成一条墙）。 */
export const MAX_PER_COLUMN = 40;

let arrowSeq = 0;

/** SVG 元素工厂。 */
function s(tag, attrs = {}, kids = []) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    node.setAttribute(key, String(value));
  }
  for (const kid of kids) node.append(kid);
  return node;
}

function txt(value) {
  return document.createTextNode(value);
}

function boxWidth(name) {
  return Math.min(230, Math.max(66, name.length * 7 + 24));
}

/**
 * 从 (cx,cy) 沿单位向量 (ux,uy) 射出，落在以该点为中心的矩形边界上的交点。
 * 用来把箭头的起止点从「节点中心」挪到「节点边缘」，否则箭头会被节点盖住。
 */
function rectEdge(cx, cy, ux, uy, halfW, halfH) {
  const tx = Math.abs(ux) < 1e-6 ? Infinity : halfW / Math.abs(ux);
  const ty = Math.abs(uy) < 1e-6 ? Infinity : halfH / Math.abs(uy);
  const t = Math.min(tx, ty);
  return { x: cx + ux * t, y: cy + uy * t };
}

function arrowDefs(id) {
  const marker = s("marker", {
    id,
    viewBox: "0 0 10 10",
    refX: "9",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.append(s("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "garrow" }));
  return s("defs", {}, [marker]);
}

/** 把点击事件转成 onPick(包名)：绑一次，重复渲染不会叠加监听。
 *  `ignore()` 用于拖拽平移后吞掉那一次 click。 */
function bindPick(container, onPick, ignore = () => false) {
  container.onclick = (event) => {
    if (ignore()) return;
    const group = event.target.closest?.("[data-name]");
    if (group) onPick(group.getAttribute("data-name"));
  };
}

// ---------------------------------------------------------------------------
// 分层布局：列 = 侧别 + 深度
// ---------------------------------------------------------------------------

function columnX(key) {
  const [side, depthText] = key.split(":");
  const depth = Number(depthText);
  if (side === "dep") return -depth * COL_W;
  if (side === "rdep") return depth * COL_W;
  return 0;
}

export function renderNeighborhood(container, payload, onPick) {
  container.replaceChildren();
  container.scrollTop = 0;
  const { nodes, edges } = payload;
  const arrowId = `dep-arrow-${(arrowSeq += 1)}`;

  // 分列（左：依赖，中：中心，右：被依赖），列内按子图内度数降序
  const columns = new Map();
  for (const node of nodes) {
    const key = node.side === "root" ? "root:0" : `${node.side}:${node.depth}`;
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(node);
  }

  const visible = new Set();
  const hiddenCount = new Map();
  for (const [key, list] of columns) {
    list.sort(
      (a, b) =>
        (b.viewDegree ?? 0) - (a.viewDegree ?? 0) || b.rdeps - a.rdeps || a.name.localeCompare(b.name),
    );
    const shown = key === "root:0" ? list : list.slice(0, MAX_PER_COLUMN);
    hiddenCount.set(key, list.length - shown.length);
    columns.set(key, shown);
    for (const node of shown) visible.add(node.name);
  }

  // 列内纵向居中排列
  const order = [...columns.keys()].sort((a, b) => columnX(a) - columnX(b));
  const yOf = new Map();
  let tallest = 1;
  for (const key of order) {
    const list = columns.get(key) ?? [];
    const span = list.length * BOX_H + Math.max(0, list.length - 1) * GAP_Y;
    tallest = Math.max(tallest, span);
    const start = -span / 2;
    list.forEach((node, i) => yOf.set(node.name, start + i * (BOX_H + GAP_Y)));
  }

  // 水平范围 → 平移量
  let minX = 0;
  let maxX = 0;
  for (const key of order) {
    const cx = columnX(key);
    for (const node of columns.get(key) ?? []) {
      const half = boxWidth(node.name) / 2;
      minX = Math.min(minX, cx - half);
      maxX = Math.max(maxX, cx + half);
    }
  }
  const PAD = 40;
  const HEAD = 26;
  const width = Math.max(360, maxX - minX) + PAD * 2;
  const height = tallest + PAD * 2 + HEAD;
  const ox = -minX + PAD;
  const oy = HEAD + PAD + tallest / 2;

  const pos = new Map();
  for (const key of order) {
    const cx = columnX(key) + ox;
    for (const node of columns.get(key) ?? []) {
      pos.set(node.name, { x: cx, y: (yOf.get(node.name) ?? 0) + oy });
    }
  }

  const svg = s("svg", { class: "depgraph", width, height, viewBox: `0 0 ${width} ${height}` });
  svg.append(arrowDefs(arrowId));

  // 列标题
  const headLayer = s("g", { class: "gheads" });
  for (const key of order) {
    const extra = hiddenCount.get(key) ?? 0;
    const sideName = key.startsWith("dep")
      ? `依赖 · 第 ${key.split(":")[1]} 层`
      : key.startsWith("rdep")
        ? `被依赖 · 第 ${key.split(":")[1]} 层`
        : "中心";
    const text = extra > 0 ? `${sideName}（显示前 ${MAX_PER_COLUMN} / 共 ${extra + MAX_PER_COLUMN}）` : sideName;
    headLayer.append(
      s("text", { x: columnX(key) + ox, y: 18, class: "ghead", "text-anchor": "middle" }, [txt(text)]),
    );
  }

  // 边（先画，节点覆盖其上）；起止点落在节点边缘，箭头才看得见
  const edgeLayer = s("g", { class: "gedges" });
  for (const edge of edges) {
    if (!visible.has(edge.from) || !visible.has(edge.to)) continue;
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.max(0.01, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const start = rectEdge(a.x, a.y, ux, uy, boxWidth(edge.from) / 2 + 5, BOX_H / 2 + 5);
    const end = rectEdge(b.x, b.y, -ux, -uy, boxWidth(edge.to) / 2 + 5, BOX_H / 2 + 5);
    const mx = (end.x - start.x) / 2;
    // 同列（几乎垂直）时给个向右的鼓包，免得两点连成一条看不见的竖线
    const bulge = Math.abs(end.x - start.x) < 1 ? 46 : 0;
    const d = `M ${start.x} ${start.y} C ${start.x + mx + bulge} ${start.y}, ${end.x - mx + bulge} ${end.y}, ${end.x} ${end.y}`;
    edgeLayer.append(s("path", { d, class: "gedge", "marker-end": `url(#${arrowId})` }));
  }

  // 节点
  const nodeLayer = s("g", { class: "gnodes" });
  for (const node of nodes) {
    if (!visible.has(node.name)) continue;
    const p = pos.get(node.name);
    if (!p) continue;
    const w = boxWidth(node.name);
    const group = s("g", {
      class: `gnode ${node.side}`,
      "data-name": node.name,
      transform: `translate(${p.x}, ${p.y})`,
    });
    group.append(s("rect", { x: -w / 2, y: -BOX_H / 2, width: w, height: BOX_H, rx: 6, class: "gbox" }));
    group.append(
      s("text", { x: 0, y: 4, class: "glabel", "text-anchor": "middle" }, [txt(node.name)]),
    );
    group.append(s("title", {}, [txt(nodeTitle(node))]));
    nodeLayer.append(group);
  }

  svg.append(headLayer, edgeLayer, nodeLayer);
  container.append(svg);
  bindPick(container, onPick);
}

function nodeTitle(node) {
  const lines = [`${node.name} ${node.version}`];
  if (typeof node.viewDegree === "number") lines.push(`子图内连接 ${node.viewDegree} 条`);
  lines.push(`全系统：依赖 ${node.deps} 个 · 被 ${node.rdeps} 个依赖`);
  lines.push("点击以此为新的中心");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// 力导向布局：Barnes-Hut 四叉树（O(n log n)/轮）+ 确定性初值
// ---------------------------------------------------------------------------

/** 四叉树节点。`mass` 为 0 表示空；有 `body` 无 `kids` 表示叶。 */
function makeKids(node) {
  const mx = (node.x0 + node.x1) / 2;
  const my = (node.y0 + node.y1) / 2;
  const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1, mass: 0, cx: 0, cy: 0, body: null, kids: null });
  return [
    box(node.x0, node.y0, mx, my), // NW
    box(mx, node.y0, node.x1, my), // NE
    box(node.x0, my, mx, node.y1), // SW
    box(mx, my, node.x1, node.y1), // SE
  ];
}

function quadIndex(node, point) {
  const mx = (node.x0 + node.x1) / 2;
  const my = (node.y0 + node.y1) / 2;
  return (point.y < my ? 0 : 2) + (point.x < mx ? 0 : 1);
}

function insertBody(node, point, depth) {
  if (node.mass === 0) {
    node.body = point;
    node.mass = 1;
    node.cx = point.x;
    node.cy = point.y;
    return;
  }
  if (!node.kids) {
    if (depth >= 20) {
      // 退化（多个点重合）：直接把质量并进来，不再细分
      const m = node.mass + 1;
      node.cx = (node.cx * node.mass + point.x) / m;
      node.cy = (node.cy * node.mass + point.y) / m;
      node.mass = m;
      return;
    }
    const body = node.body;
    node.body = null;
    node.kids = makeKids(node);
    insertBody(node.kids[quadIndex(node, body)], body, depth + 1);
  }
  insertBody(node.kids[quadIndex(node, point)], point, depth + 1);
  const m = node.mass + 1;
  node.cx = (node.cx * node.mass + point.x) / m;
  node.cy = (node.cy * node.mass + point.y) / m;
  node.mass = m;
}

function buildTree(points, width, height) {
  const root = { x0: 0, y0: 0, x1: width, y1: height, mass: 0, cx: 0, cy: 0, body: null, kids: null };
  for (const point of points) insertBody(root, point, 0);
  return root;
}

/** 单点斥力：把 (ox,oy) 处强度为 `strength` 的斥力累加到 `out`。 */
function repel(point, ox, oy, strength, out) {
  let dx = point.x - ox;
  let dy = point.y - oy;
  let dist2 = dx * dx + dy * dy;
  if (dist2 < 0.01) {
    dx = 0.01;
    dy = 0.01;
    dist2 = 0.0002;
  }
  const dist = Math.sqrt(dist2);
  const force = strength / dist;
  out.dx += (dx / dist) * force;
  out.dy += (dy / dist) * force;
}

/** Barnes-Hut 近似：远离的簇用质心代替逐个累加（theta 越大越快越糙）。 */
function accumulateRepulsion(node, point, k2, theta, out) {
  if (node.mass === 0) return;
  if (!node.kids) {
    if (node.body !== point) repel(point, node.cx, node.cy, k2, out);
    return;
  }
  const size = node.x1 - node.x0;
  const dist = Math.max(0.01, Math.hypot(node.cx - point.x, node.cy - point.y));
  if (size / dist < theta) {
    repel(point, node.cx, node.cy, k2 * node.mass, out);
    return;
  }
  for (const kid of node.kids) accumulateRepulsion(kid, point, k2, theta, out);
}

/**
 * Fruchterman–Reingold（斥力部分用 Barnes-Hut 近似）。
 * 初值与迭代都是确定性的（无随机），同一份数据每次得到同一张图。
 */
export function forceLayout(nodes, edges, { width, height, iterations, theta = 0.9 } = {}) {
  const n = nodes.length;
  const pos = new Map();
  const radius = Math.min(width, height) * 0.34;
  nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, n);
    pos.set(node.name, {
      x: width / 2 + Math.cos(angle) * radius,
      y: height / 2 + Math.sin(angle) * radius,
      dx: 0,
      dy: 0,
    });
  });
  const points = [...pos.values()];
  const links = [];
  for (const edge of edges) {
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (a && b) links.push([a, b]);
  }

  const k = Math.sqrt((width * height) / Math.max(1, n));
  const k2 = k * k;
  const steps = iterations ?? (n > 500 ? 200 : n > 200 ? 260 : 320);
  let temp = Math.min(width, height) / 9;

  for (let step = 0; step < steps; step += 1) {
    for (const p of points) {
      p.dx = 0;
      p.dy = 0;
    }
    const tree = buildTree(points, width, height);
    for (const p of points) accumulateRepulsion(tree, p, k2, theta, p);

    // 引力（沿边）
    for (const [a, b] of links) {
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const force = (dist * dist) / k;
      const ux = dx / dist;
      const uy = dy / dist;
      a.dx -= ux * force;
      a.dy -= uy * force;
      b.dx += ux * force;
      b.dy += uy * force;
    }

    // 向心 + 限幅位移
    for (const p of points) {
      p.dx += (width / 2 - p.x) * 0.012;
      p.dy += (height / 2 - p.y) * 0.012;
      const dist = Math.max(0.01, Math.hypot(p.dx, p.dy));
      const step2 = Math.min(dist, temp);
      p.x = Math.max(26, Math.min(width - 26, p.x + (p.dx / dist) * step2));
      p.y = Math.max(26, Math.min(height - 26, p.y + (p.dy / dist) * step2));
    }
    temp *= 0.985;
  }
  return pos;
}

// ---------------------------------------------------------------------------
// 缩放 / 平移（世界坐标 = viewBox）
// ---------------------------------------------------------------------------

function enablePanZoom(svg, world, viewport) {
  const state = { x: 0, y: 0, w: world.w, h: world.h };
  const apply = () => svg.setAttribute("viewBox", `${state.x} ${state.y} ${state.w} ${state.h}`);
  let dragged = false;

  svg.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const fx = (event.clientX - rect.left) / rect.width;
      const fy = (event.clientY - rect.top) / rect.height;
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
      const minW = viewport.w / 12;
      const w = Math.min(world.w * 1.2, Math.max(minW, state.w / factor));
      const scale = w / state.w;
      const h = state.h * scale;
      const wx = state.x + fx * state.w;
      const wy = state.y + fy * state.h;
      state.x = wx - fx * w;
      state.y = wy - fy * h;
      state.w = w;
      state.h = h;
      apply();
    },
    { passive: false },
  );

  let drag = null;
  svg.addEventListener("pointerdown", (event) => {
    drag = { px: event.clientX, py: event.clientY, sx: state.x, sy: state.y };
    dragged = false;
    svg.setPointerCapture?.(event.pointerId);
    svg.classList.add("grabbing");
  });
  svg.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const moved = Math.abs(event.clientX - drag.px) + Math.abs(event.clientY - drag.py);
    if (moved > 4) dragged = true;
    if (!dragged) return;
    const rect = svg.getBoundingClientRect();
    state.x = drag.sx - ((event.clientX - drag.px) * state.w) / rect.width;
    state.y = drag.sy - ((event.clientY - drag.py) * state.h) / rect.height;
    apply();
  });
  const stop = () => {
    drag = null;
    svg.classList.remove("grabbing");
  };
  svg.addEventListener("pointerup", stop);
  svg.addEventListener("pointercancel", stop);
  svg.addEventListener("pointerleave", stop);

  return {
    reset() {
      state.x = 0;
      state.y = 0;
      state.w = world.w;
      state.h = world.h;
      apply();
    },
    /** 供 bindPick 使用：拖拽后吞掉那次 click。 */
    consumeDrag() {
      const was = dragged;
      dragged = false;
      return was;
    },
  };
}

// ---------------------------------------------------------------------------
// 通用力导向渲染（邻域诱导子图 / 全系统骨架共用）
// ---------------------------------------------------------------------------

/**
 * @param payload `{ nodes, edges }`
 * @param options.weight      决定圆大小与热度的指标（默认全系统入度）
 * @param options.labelCount  贴出标签的节点数（其余靠悬停）
 * @param options.emptyText   空图提示
 * @returns 控制器（`reset()` 重置缩放）
 */
export function renderForce(container, payload, options = {}) {
  const {
    onPick = () => {},
    weight = (node) => node.rdeps ?? 0,
    labelCount = 20,
    emptyText = "没有可显示的节点。",
  } = options;

  container.replaceChildren();
  const { nodes, edges } = payload;
  if (!nodes.length) {
    container.append(el("p", { class: "muted", text: emptyText }));
    return { reset() {} };
  }

  const viewportW = Math.max(680, container.clientWidth || 900);
  const viewportH = Math.max(420, Math.round(viewportW * 0.58));
  // 节点越多，世界画布越大（配合缩放，既不全挤在一起、也不强行缩到看不清）
  const scale = Math.min(3, Math.max(1, Math.sqrt(nodes.length / 40)));
  const world = { w: Math.round(viewportW * scale), h: Math.round(viewportH * scale) };
  const pos = forceLayout(nodes, edges, { width: world.w, height: world.h });

  const maxWeight = Math.max(...nodes.map(weight), 1);
  const radiusScale = nodes.length > 300 ? 0.55 : nodes.length > 120 ? 0.8 : 1;
  const radiusOf = (node) => (2.5 + 11 * Math.sqrt(Math.max(0, weight(node)) / maxWeight)) * radiusScale;
  const radiusByName = new Map(nodes.map((node) => [node.name, radiusOf(node)]));

  const arrowId = `dep-arrow-${(arrowSeq += 1)}`;
  const svg = s("svg", {
    class: "depgraph zoomable",
    width: viewportW,
    height: viewportH,
    viewBox: `0 0 ${world.w} ${world.h}`,
  });
  svg.append(arrowDefs(arrowId));

  // 只给权重最高的若干节点贴标签，避免字叠字
  const labeled = new Set(
    [...nodes]
      .sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name))
      .slice(0, labelCount)
      .map((node) => node.name),
  );

  for (const edge of edges) {
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.max(0.01, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const ra = (radiusByName.get(edge.from) ?? 3) + 2;
    const rb = (radiusByName.get(edge.to) ?? 3) + 5;
    svg.append(
      s("line", {
        x1: a.x + ux * ra,
        y1: a.y + uy * ra,
        x2: b.x - ux * rb,
        y2: b.y - uy * rb,
        class: "gedge",
        "marker-end": `url(#${arrowId})`,
      }),
    );
  }

  for (const node of nodes) {
    const p = pos.get(node.name);
    if (!p) continue;
    const radius = radiusOf(node);
    const hue = 214 - 200 * (weight(node) / maxWeight); // 蓝 → 红：权重越高越“热”
    const group = s("g", { class: "gnode", "data-name": node.name, transform: `translate(${p.x}, ${p.y})` });
    group.append(s("circle", { r: radius, class: "gcircle", fill: `hsl(${hue} 72% 54%)` }));
    if (labeled.has(node.name)) {
      group.append(s("text", { y: -radius - 5, class: "glabel", "text-anchor": "middle" }, [txt(node.name)]));
    }
    group.append(s("title", {}, [txt(nodeTitle(node))]));
    svg.append(group);
  }

  container.append(svg);
  const zoom = enablePanZoom(svg, world, { w: viewportW, h: viewportH });
  bindPick(container, onPick, () => zoom.consumeDrag());
  return { reset: zoom.reset };
}

/** 骨架图 = 力导向，权重用全系统入度。 */
export function renderBackbone(container, backbone, onPick) {
  return renderForce(container, backbone, {
    onPick,
    weight: (node) => node.rdeps ?? 0,
    labelCount: 20,
    emptyText: "没有可显示的骨架。",
  });
}

// ---------------------------------------------------------------------------
// 枢纽排行
// ---------------------------------------------------------------------------

export function renderHubRanking(container, items, onPick) {
  container.replaceChildren();
  const max = Math.max(...items.map((item) => item.rdeps), 1);
  for (const item of items) {
    const bar = el("i", { style: `width:${(item.rdeps / max) * 100}%` });
    const row = el(
      "button",
      { class: "hubrow", type: "button", onclick: () => onPick(item.name), title: `${item.version}` },
      [
        el("span", { class: "hubname", text: item.name }),
        el("span", { class: "hubbar" }, [bar]),
        el("span", { class: "hubcount", text: String(item.rdeps) }),
      ],
    );
    container.append(row);
  }
}
