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

async function show(id) {
  setActive(id);
  clear(panel);
  panel.append(el("p", { class: "muted", text: "加载中…" }));
  setStatus("加载中…");
  try {
    const render = await loadView(id);
    clear(panel);
    await render(panel);
    setStatus("就绪");
  } catch (error) {
    clear(panel);
    panel.append(
      el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }),
    );
    setStatus("出错", true);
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
