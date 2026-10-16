// apps 模块视图：把"有界面的软件"聚合出来。
//
// 应用 = 主体（pacman 包 / 本地目录 / sysmgr 项目）× 界面面（.desktop 启动项 / 端口）。
// 数据全部实时来自 /api/apps（后端 join pacman + ss + 项目/登记）；本页不写库。
import { api, apiSend, el, clear, setStatus, cards, loadStyle } from "/lib.js";

const UI_LABEL = { gui: "GUI", web: "Web" };

function uiBadge(ui) {
  return el("span", { class: `ui-badge u-${ui}`, text: UI_LABEL[ui] ?? ui });
}

export async function render(panel) {
  await loadStyle("/modules/apps.css");

  let data = { stats: {}, items: [], desktopDirs: [] };
  let projects = [];
  let includeNoDisplay = false;

  async function load() {
    const [apps, list] = await Promise.all([
      api(`/api/apps${includeNoDisplay ? "?hidden=1" : ""}`),
      api("/api/projects"),
    ]);
    data = apps;
    projects = list.items;
  }
  await load();

  const cardsHost = el("div", { class: "cards-host" });
  const filter = el("input", {
    class: "filter",
    type: "search",
    placeholder: "按应用名 / 包 / 目录 / 可执行 / 端口过滤…",
  });
  const onlyWeb = el("input", { type: "checkbox", id: "apps-only-web" });
  const onlyUnmanaged = el("input", { type: "checkbox", id: "apps-only-unmanaged" });
  const onlyRunning = el("input", { type: "checkbox", id: "apps-only-running" });
  const showNoDisplay = el("input", { type: "checkbox", id: "apps-show-hidden" });
  const tableHost = el("div", { class: "table-host" });

  // ---- 单元格 --------------------------------------------------------------
  function nameCell(app) {
    const cell = el("div", { class: "app-name" }, [el("span", { text: app.name })]);
    if (app.projectName) {
      cell.append(
        el("span", {
          class: `app-tag${app.assignedProjectId !== null ? " manual" : ""}`,
          text: `项目 ${app.projectName}`,
          title: app.assignedProjectId !== null ? "手工指派" : "由可执行文件路径推导",
        }),
      );
    }
    if (app.launchers.length > 1) {
      cell.append(
        el("span", {
          class: "app-count muted",
          text: `${app.launchers.length} 个启动项`,
          title: app.launchers.map((l) => l.name).join(" / "),
        }),
      );
    }
    return cell;
  }

  /** 指派：把该应用的全部 desktop 启动项挂到某个项目（或解除）。 */
  function assignCell(app) {
    if (!app.launchers.length) return el("span", { class: "muted", text: "—" }); // 项目型 Web 应用天然归属
    const select = el("select", { class: "assign", title: "指派到项目（手工优先于自动推导）" });
    select.append(el("option", { value: "", text: "自动" }));
    for (const project of projects) {
      select.append(el("option", { value: String(project.id), text: project.name }));
    }
    select.value = app.assignedProjectId === null ? "" : String(app.assignedProjectId);
    select.addEventListener("change", async () => {
      const projectId = select.value === "" ? null : Number(select.value);
      select.disabled = true;
      try {
        await apiSend("/api/apps/assign", "POST", {
          paths: app.launchers.map((l) => l.path),
          projectId,
        });
        await reload();
        setStatus("已更新归属");
      } catch (error) {
        setStatus(`指派失败：${error?.message || error}`, true);
        select.disabled = false;
      }
    });
    return select;
  }

  function sourceCell(app) {
    const cell = el("div", { class: "src" });
    if (app.package) {
      cell.append(el("span", { class: "src-pkg", text: app.package, title: `pacman 包：${app.package}` }));
      if (app.dir) cell.append(el("span", { class: "src-dir", text: app.dir, title: app.dir }));
    } else {
      cell.append(el("span", { class: "src-dir", text: app.dir ?? "（未知来源）", title: app.dir ?? "" }));
      cell.append(el("span", { class: "src-badge", text: "无主" }));
    }
    return cell;
  }

  function execCell(app) {
    if (!app.exec) return el("span", { class: "muted", text: "—" });
    return el("span", { class: "exec", text: app.exec, title: app.exec });
  }

  function uiCell(app) {
    return el("div", { class: "uis" }, app.ui.map(uiBadge));
  }

  function portsCell(app) {
    if (!app.ports.length) return el("span", { class: "muted", text: "—" });
    const cell = el("div", { class: "ports" });
    for (const port of app.ports) {
      cell.append(
        el("span", { class: `port-chip${port.suggested ? " suggest" : ""}` }, [
          el("span", { class: "port-key", text: `${port.protocol}/${port.port}` }),
          port.purpose
            ? el("span", { class: "port-purpose", text: port.purpose, title: port.purpose })
            : el("span"),
          el("span", { class: `port-flag ${port.listening ? "on" : "off"}`, text: port.listening ? "监听" : "未运行" }),
        ]),
      );
    }
    return cell;
  }

  // ---- 绘制 ----------------------------------------------------------------
  function drawCards() {
    const s = data.stats;
    clear(cardsHost);
    cardsHost.append(
      cards([
        { label: "应用", value: s.apps ?? 0 },
        { label: "GUI", value: s.gui ?? 0, hint: "有 desktop 启动项" },
        { label: "Web", value: s.web ?? 0, hint: "有监听端口" },
        { label: "有主", value: s.packaged ?? 0, hint: "有 pacman 包" },
        { label: "无主", value: s.unmanaged ?? 0, hint: "解压 / 手工放置" },
        { label: "运行中", value: s.running ?? 0, hint: "端口在监听" },
      ]),
    );
  }

  function draw() {
    const q = filter.value.trim().toLowerCase();
    const wantWeb = onlyWeb.checked;
    const wantUnmanaged = onlyUnmanaged.checked;
    const wantRunning = onlyRunning.checked;
    clear(tableHost);

    const rows = [];
    for (const app of data.items) {
      if (wantWeb && !app.ui.includes("web")) continue;
      if (wantUnmanaged && app.package) continue;
      if (wantRunning && !app.running) continue;
      const haystack = [
        app.name,
        app.package,
        app.dir,
        app.exec,
        app.projectName,
        ...app.ports.map((p) => `${p.protocol}/${p.port} ${p.purpose ?? ""}`),
        ...app.launchers.map((l) => l.name),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (q && !haystack.includes(q)) continue;
      rows.push(app);
    }

    if (!rows.length) {
      tableHost.append(el("p", { class: "muted", text: "没有匹配的应用。" }));
      return;
    }

    const head = ["应用", "来源", "可执行", "界面", "端口", "指派"];
    const tbody = el("tbody");
    for (const app of rows) {
      tbody.append(
        el("tr", {}, [
          el("td", {}, [nameCell(app)]),
          el("td", {}, [sourceCell(app)]),
          el("td", {}, [execCell(app)]),
          el("td", {}, [uiCell(app)]),
          el("td", {}, [portsCell(app)]),
          el("td", {}, [assignCell(app)]),
        ]),
      );
    }
    tableHost.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [el("tr", {}, head.map((h) => el("th", { text: h })))]),
        tbody,
      ]),
    );
  }

  async function reload() {
    await load();
    drawCards();
    draw();
  }

  filter.addEventListener("input", draw);
  onlyWeb.addEventListener("change", draw);
  onlyUnmanaged.addEventListener("change", draw);
  onlyRunning.addEventListener("change", draw);
  showNoDisplay.addEventListener("change", async () => {
    includeNoDisplay = showNoDisplay.checked;
    try {
      await reload();
    } catch (error) {
      setStatus(`刷新失败：${error?.message || error}`, true);
    }
  });

  clear(panel);
  panel.append(
    cardsHost,
    el("div", { class: "toolbar" }, [
      el("label", { class: "toggle" }, [onlyWeb, el("span", { text: "只看 Web" })]),
      el("label", { class: "toggle" }, [onlyUnmanaged, el("span", { text: "只看无主" })]),
      el("label", { class: "toggle" }, [onlyRunning, el("span", { text: "只看运行中" })]),
      el("label", { class: "toggle" }, [showNoDisplay, el("span", { text: "显示无菜单项" })]),
      filter,
    ]),
    tableHost,
    el("p", {
      class: "muted",
      text: "应用 = 有界面的软件：有 .desktop 启动项（GUI）或有监听端口的项目（Web）。以此实时 join pacman / ss / 项目数据，不落库。",
    }),
    el("p", {
      class: "muted",
      text: "「指派」用于把你自己写的启动项挂到项目——exe 落在项目目录外时自动推导不出，只有手工指派能表达。",
    }),
    el("p", { class: "muted dirs", text: `desktop 目录：${data.desktopDirs.join(" · ")}` }),
  );

  drawCards();
  draw();
  setStatus("就绪");
}
