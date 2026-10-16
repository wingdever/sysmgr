// desktops 模块视图：.desktop 文件的"原样观察"。
//
// 与「应用」页互补：应用页只列进菜单的应用，这里把**全部** .desktop 条目
// （含 NoDisplay / 非 Application / 无效）都列出来，并说明为何没进应用。
// 数据实时来自 /api/desktops；原始文件内容按需从 /api/desktops/content 取。本页只读、不写库。
import { api, el, clear, setStatus, cards, loadStyle } from "/lib.js";

const STATUS_LABEL = {
  app: "进菜单",
  "no-display": "无菜单项",
  hidden: "已删除",
  "not-application": "非 Application",
  invalid: "无效",
};

export async function render(panel) {
  await loadStyle("/modules/desktops.css");

  let data = { stats: {}, items: [], desktopDirs: [] };
  async function load() {
    data = await api("/api/desktops");
  }
  await load();

  const cardsHost = el("div", { class: "cards-host" });
  const filter = el("input", {
    class: "filter",
    type: "search",
    placeholder: "按名称 / 路径 / Exec / 分类 / 包 / 应用过滤…",
  });
  const onlyNoDisplay = el("input", { type: "checkbox", id: "desktops-only-nodisplay" });
  const onlyUnmanaged = el("input", { type: "checkbox", id: "desktops-only-unmanaged" });
  const onlyOrphan = el("input", { type: "checkbox", id: "desktops-only-orphan" });
  const tableHost = el("div", { class: "table-host" });

  // ---- 原始内容对话框 ------------------------------------------------------
  const rawTitle = el("h3");
  const rawPath = el("div", { class: "raw-path muted" });
  const rawBody = el("pre", { class: "raw-body" });
  const rawClose = el("button", { class: "btn", text: "关闭" });
  const rawDialog = el("dialog", { class: "editor raw-dlg" }, [
    rawTitle,
    rawPath,
    rawBody,
    el("div", { class: "dlg-actions" }, [rawClose]),
  ]);
  rawClose.addEventListener("click", () => rawDialog.close());

  async function showRaw(item) {
    rawTitle.textContent = item.name ?? "（未命名）";
    rawPath.textContent = item.path;
    rawBody.textContent = "加载中…";
    rawDialog.showModal();
    try {
      const res = await api(`/api/desktops/content?path=${encodeURIComponent(item.path)}`);
      rawBody.textContent = res.content;
    } catch (error) {
      rawBody.textContent = `读取失败：${error?.message || error}`;
    }
  }

  // ---- 单元格 --------------------------------------------------------------
  function nameCell(d) {
    const cell = el("div", { class: "d-name" }, [
      el("span", { class: "d-title", text: d.name ?? "（未命名）" }),
    ]);
    cell.append(
      el("span", {
        class: `d-badge s-${d.status}`,
        text: STATUS_LABEL[d.status] ?? d.status,
        title: d.reason ?? "",
      }),
    );
    if (d.terminal) cell.append(el("span", { class: "d-badge", text: "终端" }));
    if (d.package === null) cell.append(el("span", { class: "d-badge warn", text: "无主" }));
    return cell;
  }

  function pathCell(d) {
    return el("span", { class: "d-path mono", text: d.path, title: d.path });
  }

  function execCell(d) {
    const cell = el("div", { class: "d-exec" });
    if (d.execRaw) cell.append(el("code", { class: "raw-line", text: `Exec=${d.execRaw}` }));
    else cell.append(el("span", { class: "muted", text: "（无 Exec）" }));
    if (d.exec) {
      const resolved = d.args.length ? `${d.exec} ${d.args.join(" ")}` : d.exec;
      cell.append(el("span", { class: "muted resolved", text: `→ ${resolved}`, title: resolved }));
    } else if (d.execRaw) {
      cell.append(el("span", { class: "resolved miss", text: "→ 可执行未找到" }));
    }
    return cell;
  }

  function catCell(d) {
    if (!d.categories.length) return el("span", { class: "muted", text: "—" });
    return el(
      "div",
      { class: "d-cats" },
      d.categories.map((c) => el("span", { class: "cat", text: c })),
    );
  }

  function sourceCell(d) {
    const cell = el("div", { class: "d-src" });
    cell.append(
      d.package
        ? el("span", { class: "pkg", text: d.package, title: `pacman 包：${d.package}` })
        : el("span", { class: "muted", text: "无主" }),
    );
    if (d.type && d.type !== "Application") cell.append(el("span", { class: "muted", text: `Type=${d.type}` }));
    return cell;
  }

  function appCell(d) {
    if (d.appId === null) return el("span", { class: "muted", text: d.reason ?? "未归入应用" });
    return el("span", { class: "d-app", text: d.appName, title: d.appId });
  }

  function actionCell(d) {
    return el("button", {
      class: "btn small",
      text: "原始",
      title: "查看原始文件内容",
      onclick: () => showRaw(d),
    });
  }

  // ---- 绘制 ----------------------------------------------------------------
  function drawCards() {
    const s = data.stats;
    clear(cardsHost);
    cardsHost.append(
      cards([
        { label: "全部条目", value: s.total ?? 0, hint: "扫描到的 .desktop" },
        { label: "进菜单", value: s.apps ?? 0, hint: "会出现在应用页" },
        { label: "无菜单项", value: s.noDisplay ?? 0, hint: "NoDisplay=true" },
        { label: "非 Application", value: s.notApplication ?? 0 },
        { label: "无主", value: s.unmanaged ?? 0, hint: "无 pacman 包" },
        { label: "未归入应用", value: s.orphan ?? 0 },
      ]),
    );
  }

  function draw() {
    const q = filter.value.trim().toLowerCase();
    const wantNoDisplay = onlyNoDisplay.checked;
    const wantUnmanaged = onlyUnmanaged.checked;
    const wantOrphan = onlyOrphan.checked;
    clear(tableHost);

    const rows = [];
    for (const d of data.items) {
      if (wantNoDisplay && d.status !== "no-display") continue;
      if (wantUnmanaged && d.package !== null) continue;
      if (wantOrphan && d.appId !== null) continue;
      const haystack = [
        d.name,
        d.path,
        d.execRaw,
        d.exec,
        d.package,
        d.appName,
        d.type,
        d.reason,
        ...d.categories,
        ...d.args,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (q && !haystack.includes(q)) continue;
      rows.push(d);
    }

    if (!rows.length) {
      tableHost.append(el("p", { class: "muted", text: "没有匹配的 .desktop 条目。" }));
      return;
    }

    const head = ["名称", "路径", "Exec", "分类", "来源", "归属应用", ""];
    const tbody = el("tbody");
    for (const d of rows) {
      tbody.append(
        el("tr", { class: d.status === "app" ? "" : "row-dim" }, [
          el("td", {}, [nameCell(d)]),
          el("td", {}, [pathCell(d)]),
          el("td", {}, [execCell(d)]),
          el("td", {}, [catCell(d)]),
          el("td", {}, [sourceCell(d)]),
          el("td", {}, [appCell(d)]),
          el("td", {}, [actionCell(d)]),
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

  filter.addEventListener("input", draw);
  onlyNoDisplay.addEventListener("change", draw);
  onlyUnmanaged.addEventListener("change", draw);
  onlyOrphan.addEventListener("change", draw);

  clear(panel);
  panel.append(
    cardsHost,
    el("div", { class: "toolbar" }, [
      el("label", { class: "toggle" }, [onlyNoDisplay, el("span", { text: "只看无菜单项" })]),
      el("label", { class: "toggle" }, [onlyUnmanaged, el("span", { text: "只看无主" })]),
      el("label", { class: "toggle" }, [onlyOrphan, el("span", { text: "只看未归入应用" })]),
      filter,
    ]),
    tableHost,
    el("p", {
      class: "muted",
      text: "这里是 .desktop 文件的原样清单：应用页会被 NoDisplay / 非 Application / 缺字段的条目挡掉，本页把它们全列出来，并说明原因。",
    }),
    el("p", {
      class: "muted",
      text: "「原始」按钮读取该文件的真实内容（只读）。「归属应用」与「应用」页同口径（按命令归并）。",
    }),
    el("p", { class: "muted dirs", text: `desktop 目录：${data.desktopDirs.join(" · ")}` }),
    rawDialog,
  );

  drawCards();
  draw();
  setStatus("就绪");
}
