// 应用外壳：从 /api/modules 生成导航，并按模块 id 动态加载其视图。
//
// 插件式前端的约定：模块 `<id>` 的视图放在 /modules/<id>.js，
// 并导出一个 `render(panel)` 函数。核心的"概览"也是一个视图（id=overview）。
import { api, el, clear, setStatus } from "/lib.js";

const panel = document.getElementById("panel");
const nav = document.getElementById("nav");

const viewCache = new Map();

async function loadView(id) {
  if (!viewCache.has(id)) {
    const mod = await import(`/modules/${id}.js`);
    viewCache.set(id, mod.render);
  }
  return viewCache.get(id);
}

function setActive(id) {
  for (const btn of nav.querySelectorAll(".tab")) {
    btn.classList.toggle("active", btn.dataset.id === id);
  }
}

let currentView = "";
let showSeq = 0;

async function show(id) {
  // 点击当前页签不重载，避免无谓闪烁
  if (id === currentView) {
    setActive(id);
    return;
  }
  setActive(id);
  const seq = ++showSeq;
  nav.classList.add("loading");
  setStatus("加载中…");
  // 旧页面保持可见，新页面在离屏节点里完整渲染后再一次性替换，避免闪白与布局跳动
  const next = document.createElement("div");
  next.className = "panel-content";
  try {
    const render = await loadView(id);
    await render(next);
    if (seq !== showSeq) return;
    panel.replaceChildren(next);
    next.classList.add("panel-enter");
    currentView = id;
    setStatus("就绪");
  } catch (error) {
    if (seq !== showSeq) return;
    clear(next);
    next.append(
      el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }),
    );
    panel.replaceChildren(next);
    currentView = id;
    setStatus("出错", true);
  } finally {
    if (seq === showSeq) nav.classList.remove("loading");
  }
}

async function boot() {
  try {
    const { modules } = await api("/api/modules");
    const items = [{ id: "overview", title: "概览" }, ...modules];
    for (const item of items) {
      nav.append(el("button", { class: "tab", "data-id": item.id, text: item.title }));
    }
    nav.addEventListener("click", (event) => {
      const btn = event.target.closest(".tab");
      if (btn && btn.dataset.id) show(btn.dataset.id);
    });
    show("overview");
  } catch (error) {
    clear(panel);
    panel.append(el("p", { class: "alert warn", text: `初始化失败：${error?.message || error}` }));
    setStatus("出错", true);
  }
}

boot();
