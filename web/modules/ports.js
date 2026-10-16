// ports 模块视图：端口对账表（实时监听 × 已登记结论 × 推断建议）。
//
// 三态：matched 已登记且监听 / unclaimed 待登记 / idle 已登记未运行。
// "探索"流程：系统给出候选用途 → 你确认或修改 → 落库。
import { api, apiSend, el, clear, setStatus, cards, loadStyle } from "/lib.js";

const SCOPE_LABEL = { loopback: "仅本机", any: "通配(对外)", other: "指定地址" };
const STATUS_LABEL = { matched: "已登记", unclaimed: "待登记", idle: "未运行" };

function pickProc(entry) {
  return entry.processes.find((p) => p.cwd || p.cmdline) ?? entry.processes[0] ?? null;
}

function statusBadge(status) {
  return el("span", { class: `badge-status s-${status}`, text: STATUS_LABEL[status] ?? status });
}

/** 用途单元格：已登记显示结论，未登记显示建议（灰色，标注来源）。 */
function purposeCell(entry) {
  if (entry.claim) {
    return el("div", { class: "purpose" }, [
      el("div", { class: "purpose-name", text: entry.claim.purpose }),
      entry.claim.description
        ? el("div", { class: "purpose-desc muted", text: entry.claim.description, title: entry.claim.description })
        : el("span"),
    ]);
  }
  const s = entry.suggestion;
  if (!s || s.source === "none") {
    return el("span", { class: "muted", text: "（待探索）" });
  }
  return el("div", { class: "purpose" }, [
    el("div", { class: "purpose-name suggest", text: s.purpose }),
    el("div", { class: "purpose-desc muted", text: `建议来源：${s.source}` }),
  ]);
}

function processCell(entry) {
  if (!entry.processes.length) return el("span", { class: "muted", text: "—" });
  const p = pickProc(entry);
  if (!p) return el("span", { class: "muted", text: "—" });
  return el("div", { class: "proc" }, [
    el("div", { text: `${p.name}${p.pid ? ` (${p.pid})` : ""}` }),
    p.cwd ? el("div", { class: "muted", text: p.cwd, title: p.cwd }) : el("span"),
  ]);
}

export async function render(panel) {
  await loadStyle("/modules/ports.css");

  const [registryData, projectData] = await Promise.all([
    api("/api/ports/registry"),
    api("/api/projects"),
  ]);
  let data = registryData;

  const projectDatalist = el(
    "datalist",
    { id: "ports-project-list" },
    projectData.items.map((p) => el("option", { value: p.name })),
  );

  const cardsHost = el("div", { class: "cards-host" });
  const filter = el("input", {
    class: "filter",
    type: "search",
    placeholder: "按端口 / 用途 / 进程 / 项目目录过滤…",
  });
  const onlyUnclaimed = el("input", { type: "checkbox", id: "ports-only-unclaimed" });
  const onlyExposed = el("input", { type: "checkbox", id: "ports-only-exposed" });
  const tableHost = el("div", { class: "table-host" });

  // ---- 编辑对话框 ----------------------------------------------------------
  const dPurpose = el("input", { class: "dlg-input", type: "text", placeholder: "例：博客前端 dev server" });
  const dDesc = el("textarea", { class: "dlg-input", rows: "2", placeholder: "补充说明（可选）" });
  const dProject = el("input", {
    class: "dlg-input",
    type: "text",
    list: "ports-project-list",
    placeholder: "归属项目名（可选，会自动登记）",
  });
  const dUnit = el("input", { class: "dlg-input", type: "text", placeholder: "systemd 单元（可选）" });
  const dError = el("p", { class: "alert warn hidden" });
  const dTitle = el("h3", { text: "登记端口用途" });
  const saveBtn = el("button", { class: "btn primary", text: "保存" });
  const cancelBtn = el("button", { class: "btn", text: "取消" });
  const dialog = el("dialog", { class: "editor" }, [
    dTitle,
    el("label", { class: "field" }, [el("span", { text: "用途" }), dPurpose]),
    el("label", { class: "field" }, [el("span", { text: "说明" }), dDesc]),
    el("label", { class: "field" }, [el("span", { text: "项目" }), dProject]),
    el("label", { class: "field" }, [el("span", { text: "单元" }), dUnit]),
    dError,
    el("div", { class: "dlg-actions" }, [cancelBtn, saveBtn]),
  ]);

  let editing = null; // { port, protocol, projectPath, fromSuggestion }
  cancelBtn.addEventListener("click", () => dialog.close());

  function openEditor(entry) {
    const claim = entry.claim;
    const s = entry.suggestion;
    editing = {
      port: entry.port,
      protocol: claim?.protocol ?? entry.protocol,
      projectPath: claim ? null : (s?.projectPath ?? null),
      suggestedPurpose: claim ? null : (s?.purpose ?? ""),
    };
    dTitle.textContent = claim ? `编辑登记：${claim.protocol}/${claim.port}` : `登记端口：${entry.protocol}/${entry.port}`;
    dPurpose.value = claim?.purpose ?? s?.purpose ?? "";
    dDesc.value = claim?.description ?? (claim ? "" : s?.description ?? "");
    dProject.value = claim ? "" : (s?.projectName ?? "");
    dUnit.value = claim?.unit ?? "";
    dError.classList.add("hidden");
    dialog.showModal();
    dPurpose.focus();
  }

  saveBtn.addEventListener("click", async () => {
    if (!editing) return;
    const purpose = dPurpose.value.trim();
    if (!purpose) {
      dError.textContent = "用途不能为空";
      dError.classList.remove("hidden");
      return;
    }
    try {
      const source =
        editing.suggestedPurpose !== null && purpose === editing.suggestedPurpose
          ? "suggested"
          : "manual";
      await apiSend("/api/ports/claim", "POST", {
        port: editing.port,
        protocol: editing.protocol,
        purpose,
        description: dDesc.value.trim(),
        unit: dUnit.value.trim() || null,
        source,
        projectName: dProject.value.trim() || undefined,
        projectPath: editing.projectPath ?? undefined,
      });
      dialog.close();
      await reload();
      setStatus(`已登记 ${editing.protocol}/${editing.port}`);
    } catch (error) {
      dError.textContent = `保存失败：${error?.message || error}`;
      dError.classList.remove("hidden");
    }
  });

  async function removeClaim(entry) {
    const claim = entry.claim;
    if (!claim) return;
    try {
      await apiSend(`/api/ports/claim/${encodeURIComponent(claim.protocol)}/${claim.port}`, "DELETE");
      await reload();
      setStatus(`已删除 ${claim.protocol}/${claim.port}`);
    } catch (error) {
      setStatus(`删除失败：${error?.message || error}`, true);
    }
  }

  // ---- 绘制 ----------------------------------------------------------------
  function drawCards() {
    const s = data.stats;
    clear(cardsHost);
    cardsHost.append(
      cards([
        { label: "监听端口", value: s.listening },
        { label: "已登记", value: s.matched, hint: "有明确用途" },
        { label: "待登记", value: s.unclaimed, hint: "需要探索" },
        { label: "已登记未运行", value: s.idle, hint: "本该在跑" },
      ]),
    );
  }

  function draw() {
    const q = filter.value.trim().toLowerCase();
    const wantUnclaimed = onlyUnclaimed.checked;
    const wantExposed = onlyExposed.checked;
    clear(tableHost);

    const rows = [];
    for (const entry of data.entries) {
      if (wantUnclaimed && entry.status !== "unclaimed") continue;
      if (wantExposed && entry.scope !== "any" && entry.scope !== "other") continue;
      const p = pickProc(entry);
      const haystack = [
        String(entry.port),
        entry.protocol,
        entry.claim?.purpose,
        entry.claim?.description,
        entry.suggestion?.purpose,
        p?.name,
        p?.cwd,
        p?.cmdline,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (q && !haystack.includes(q)) continue;
      rows.push(entry);
    }

    if (!rows.length) {
      tableHost.append(el("p", { class: "muted", text: "没有匹配的端口。" }));
      return;
    }

    const head = ["协议", "端口", "地址", "范围", "用途", "状态", "进程 / 项目", "操作"];
    const tbody = el("tbody");
    for (const entry of rows) {
      const actions = el("div", { class: "row-actions" });
      if (entry.status === "unclaimed") {
        actions.append(el("button", { class: "btn small primary", text: "登记", onclick: () => openEditor(entry) }));
      } else {
        actions.append(el("button", { class: "btn small", text: "编辑", onclick: () => openEditor(entry) }));
        actions.append(el("button", { class: "btn small danger", text: "删除", onclick: () => removeClaim(entry) }));
      }

      const exposed = entry.scope === "any" || entry.scope === "other";
      const tr = el("tr", { class: exposed ? "row-exposed" : "" }, [
        el("td", { text: entry.protocol }),
        el("td", { class: "col-port", text: String(entry.port) }),
        el("td", { text: entry.address ?? "—" }),
        el("td", { text: entry.scope ? (SCOPE_LABEL[entry.scope] ?? entry.scope) : "—" }),
        el("td", {}, [purposeCell(entry)]),
        el("td", {}, [statusBadge(entry.status)]),
        el("td", {}, [processCell(entry)]),
        el("td", {}, [actions]),
      ]);
      tbody.append(tr);
    }

    tableHost.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [el("tr", {}, head.map((h) => el("th", { text: h })))]),
        tbody,
      ]),
    );
  }

  async function reload() {
    const [reg, proj] = await Promise.all([api("/api/ports/registry"), api("/api/projects")]);
    data = reg;
    clear(projectDatalist);
    for (const p of proj.items) projectDatalist.append(el("option", { value: p.name }));
    drawCards();
    draw();
  }

  filter.addEventListener("input", draw);
  onlyUnclaimed.addEventListener("change", draw);
  onlyExposed.addEventListener("change", draw);

  clear(panel);
  panel.append(
    cardsHost,
    el("div", { class: "toolbar" }, [
      el("label", { class: "toggle" }, [onlyUnclaimed, el("span", { text: "只看待登记" })]),
      el("label", { class: "toggle" }, [onlyExposed, el("span", { text: "只看对外暴露" })]),
      filter,
    ]),
    tableHost,
    el("p", {
      class: "muted",
      text: "「用途」是你对端口的判断，会持久化保存；进程/目录等只是实时证据，用于推断建议。",
    }),
    projectDatalist,
    dialog,
  );

  drawCards();
  draw();
  setStatus("就绪");
}
