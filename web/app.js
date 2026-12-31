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

// 自托管 Web 鉴权：未登录时显示令牌登录页；登录后 reload。
async function authGate() {
  var gate = document.getElementById("login-gate");
  if (!gate) { boot(); return; }
  var input = document.getElementById("login-token");
  var btn = document.getElementById("login-btn");
  var err = document.getElementById("login-error");
  var authenticated = true;
  try {
    var res = await fetch("/api/auth", { headers: { accept: "application/json" } });
    var data = await res.json();
    authenticated = !data.enabled || !!data.authenticated;
  } catch (e) {
    authenticated = true;
  }
  if (authenticated) {
    gate.classList.add("hidden");
    boot();
    return;
  }
  gate.classList.remove("hidden");
  input.focus();
  async function login() {
    err.textContent = "";
    var token = input.value.trim();
    if (!token) {
      err.textContent = "请输入访问令牌";
      input.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = "登录中…";
    try {
      var r = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ token: token }),
      });
      if (!r.ok) {
        err.textContent = r.status === 401 ? "令牌不正确，请核对后重试" : "登录失败（HTTP " + r.status + "）";
        return;
      }
      var check = await fetch("/api/auth", { headers: { accept: "application/json" } })
        .then(function (res) { return res.json(); })
        .catch(function () { return {}; });
      if (!check.authenticated) {
        err.textContent = "登录成功但浏览器未保存会话，请检查浏览器是否允许 Cookie";
        return;
      }
      btn.textContent = "登录成功，正在进入…";
      window.location.reload();
    } catch (e) {
      err.textContent = "无法连接服务器：" + (e.message || e);
    } finally {
      btn.disabled = false;
      if (btn.textContent === "登录中…") btn.textContent = "登录";
    }
  }
  btn.addEventListener("click", login);
  input.addEventListener("keydown", function (event) {
    if (event.key === "Enter") login();
  });
}

authGate();
