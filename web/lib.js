// 前端共享工具（core 级）。各模块视图 import 这些函数，保持一致的观感。

/** 统一 fetch：解析 JSON 并处理错误。 */
export async function api(path) {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

/** 写请求：POST/DELETE，JSON 体。返回解析后的 JSON，失败抛错。 */
export async function apiSend(path, method, body) {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/** 创建元素。attrs 中 class/text/html 特殊处理；on* 绑定事件；其余作为属性。
 *  falsy 的子项（null/undefined/false）会被跳过，便于写 `cond ? node : null`。 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2), value);
    else if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}

export function clear(node) {
  node.replaceChildren();
}

export function setStatus(text, isError = false) {
  const node = document.getElementById("status");
  if (!node) return;
  node.textContent = text;
  node.className = isError ? "error" : "muted";
}

export function bytesToHuman(bytes) {
  if (typeof bytes !== "number" || bytes < 0) return "-";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function card(label, value, hint = "") {
  return el("div", { class: "card" }, [
    el("div", { class: "card-label", text: label }),
    el("div", { class: "card-value", text: String(value) }),
    hint ? el("div", { class: "card-hint muted", text: hint }) : el("span"),
  ]);
}

/** items: [{label, value, hint?}] */
export function cards(items) {
  return el("div", { class: "cards" }, items.map((item) => card(item.label, item.value, item.hint)));
}

export function table(headers, rows) {
  return el("table", { class: "grid" }, [
    el("thead", {}, [el("tr", {}, headers.map((h) => el("th", { text: h })))]),
    el(
      "tbody",
      {},
      rows.map((cells) => el("tr", {}, cells.map((c) => el("td", { text: String(c) })))),
    ),
  ]);
}

/** 在容器内渲染"加载中"，随后用 render 的返回值替换。 */
export function loading(container) {
  clear(container);
  container.append(el("p", { class: "muted", text: "加载中…" }));
}

const loadedStyles = new Set();

/**
 * 按需加载模块自带的样式表（每模块一个，避免污染共享 styles.css）。
 * 失败不阻断视图。模块视图在 render 开头 `await loadStyle("/modules/<id>.css")`。
 */
export function loadStyle(href) {
  if (loadedStyles.has(href)) return Promise.resolve();
  return new Promise((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => {
      loadedStyles.add(href);
      resolve();
    };
    link.onerror = () => resolve();
    document.head.append(link);
  });
}
