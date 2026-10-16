// projects 模块视图：项目登记 + 端口归属。
//
// 数据来源：/api/projects（项目） + /api/ports/registry（实时端口 × 登记 × 建议）。
// 归属写入走 ports 模块的 /api/ports/associate（只改归属，不动端口用途）。
import { api, apiSend, el, clear, setStatus, cards, loadStyle } from "/lib.js";

const PROTOCOLS = ["tcp", "udp", "both"];

function pickProc(entry) {
  return entry.processes.find((p) => p.cwd || p.cmdline) ?? entry.processes[0] ?? null;
}

export async function render(panel) {
  await loadStyle("/modules/projects.css");

  let projects = [];
  let registry = { stats: {}, entries: [] };

  async function loadAll() {
    const [p, r] = await Promise.all([api("/api/projects"), api("/api/ports/registry")]);
    projects = p.items;
    registry = r;
  }
  await loadAll();

  const cardsHost = el("div", { class: "cards-host" });
  const filter = el("input", {
    class: "filter",
    type: "search",
    placeholder: "按项目名 / 目录 / 说明过滤…",
  });
  const listHost = el("div", { class: "proj-list" });

  // ---- 创建 / 编辑对话框 ----------------------------------------------------
  const dName = el("input", { class: "dlg-input", type: "text", placeholder: "例：blog" });
  const dPath = el("input", {
    class: "dlg-input",
    type: "text",
    placeholder: "/home/wing/Projects/blog（可选，用于自动归属）",
  });
  const dDesc = el("textarea", { class: "dlg-input", rows: "2", placeholder: "说明（可选）" });
  const dError = el("p", { class: "alert warn hidden" });
  const dTitle = el("h3", { text: "新建项目" });
  const saveBtn = el("button", { class: "btn primary", text: "保存" });
  const cancelBtn = el("button", { class: "btn", text: "取消" });
  const browseBtn = el("button", { class: "btn", text: "浏览…", onclick: () => openBrowser() });
  const dialog = el("dialog", { class: "editor" }, [
    dTitle,
    el("label", { class: "field" }, [el("span", { text: "项目名" }), dName]),
    el("label", { class: "field" }, [
      el("span", { text: "目录" }),
      el("div", { class: "path-row" }, [dPath, browseBtn]),
    ]),
    el("label", { class: "field" }, [el("span", { text: "说明" }), dDesc]),
    dError,
    el("div", { class: "dlg-actions" }, [cancelBtn, saveBtn]),
  ]);

  let editing = null; // 正在编辑的项目；null 表示新建

  function showDlgError(message) {
    dError.textContent = message;
    dError.classList.remove("hidden");
  }

  function openEditor(project) {
    editing = project ?? null;
    dTitle.textContent = project ? `编辑项目：${project.name}` : "新建项目";
    dName.value = project?.name ?? "";
    dPath.value = project?.path ?? "";
    dDesc.value = project?.description ?? "";
    dError.classList.add("hidden");
    dialog.showModal();
    dName.focus();
  }

  cancelBtn.addEventListener("click", () => dialog.close());

  saveBtn.addEventListener("click", async () => {
    const name = dName.value.trim();
    if (!name) {
      showDlgError("项目名不能为空");
      return;
    }
    const payload = {
      name,
      path: dPath.value.trim() || null,
      description: dDesc.value.trim(),
    };
    try {
      if (editing) await apiSend(`/api/projects/${editing.id}`, "PUT", payload);
      else await apiSend("/api/projects", "POST", payload);
      dialog.close();
      await reload();
      setStatus(editing ? "项目已更新" : "项目已创建");
    } catch (error) {
      showDlgError(`保存失败：${error?.message || error}`);
    }
  });

  // ---- 目录浏览器（导入项目用） --------------------------------------------
  const bPathInput = el("input", { class: "dlg-input", type: "text", placeholder: "/home/wing" });
  const bHidden = el("input", { type: "checkbox", id: "proj-browse-hidden" });
  const bShortcuts = el("div", { class: "shortcuts" });
  const bList = el("div", { class: "dir-list" });
  const bNote = el("p", { class: "muted note hidden" });
  const bError = el("p", { class: "alert warn hidden" });
  const bUpBtn = el("button", { class: "btn small", text: "↑ 上级" });
  const bPickBtn = el("button", { class: "btn primary", text: "选择此目录" });
  const bCancelBtn = el("button", { class: "btn", text: "取消" });
  const browser = el("dialog", { class: "editor browser" }, [
    el("h3", { text: "选择项目目录" }),
    el("div", { class: "browse-bar" }, [bUpBtn, bPathInput, bPickBtn]),
    el("div", { class: "browse-meta" }, [
      el("label", { class: "toggle" }, [bHidden, el("span", { text: "显示隐藏目录" })]),
      bShortcuts,
    ]),
    bNote,
    bError,
    bList,
    el("div", { class: "dlg-actions" }, [bCancelBtn]),
  ]);

  let currentDir = null;

  /** 目录路径 → 已登记项目名（用于提示"该目录已是项目"）。 */
  function projectByPath() {
    const map = new Map();
    for (const p of projects) if (p.path) map.set(p.path, p.name);
    return map;
  }

  async function browseTo(path) {
    bError.classList.add("hidden");
    bNote.classList.add("hidden");
    clear(bList);
    bList.append(el("p", { class: "muted", text: "加载中…" }));

    const query = `hidden=${bHidden.checked ? 1 : 0}${path ? `&path=${encodeURIComponent(path)}` : ""}`;
    let data;
    try {
      data = await api(`/api/fs/dirs?${query}`);
    } catch (error) {
      currentDir = null;
      clear(bList);
      bError.textContent = error?.message || String(error);
      bError.classList.remove("hidden");
      return;
    }

    currentDir = data;
    bPathInput.value = data.path;
    bUpBtn.disabled = !data.parent;
    bPickBtn.textContent = `选择「${data.name}」`;

    const known = projectByPath();
    if (known.has(data.path)) {
      bNote.textContent = `该目录已是项目「${known.get(data.path)}」。`;
      bNote.classList.remove("hidden");
    }

    clear(bShortcuts);
    for (const s of data.shortcuts) {
      bShortcuts.append(
        el("button", { class: "subtab", text: s.label, onclick: () => browseTo(s.path) }),
      );
    }

    clear(bList);
    if (!data.entries.length) {
      bList.append(el("p", { class: "muted empty", text: "（没有子目录）" }));
      return;
    }
    for (const entry of data.entries) {
      const pick = el("button", { class: "btn small", text: "选择" });
      pick.addEventListener("click", (event) => {
        event.stopPropagation();
        pickDir(entry.path);
      });
      const row = el("div", { class: "dir-row", onclick: () => browseTo(entry.path) }, [
        el("span", { class: "dir-icon", text: "📁" }),
        el("span", { class: "dir-name", text: entry.name }),
      ]);
      if (known.has(entry.path)) {
        row.append(el("span", { class: "dir-badge", text: `已登记：${known.get(entry.path)}` }));
      }
      row.append(pick);
      bList.append(row);
    }
    if (data.truncated) {
      bList.append(el("p", { class: "muted empty", text: "目录过多，仅显示前 2000 项。" }));
    }
  }

  function openBrowser(startPath) {
    bError.classList.add("hidden");
    bNote.classList.add("hidden");
    if (!browser.open) browser.showModal();
    browseTo((startPath ?? dPath.value.trim()) || "");
  }

  /** 选定目录：若是"导入流"则打开新建对话框并预填（名称取目录名）。 */
  function pickDir(dirPath) {
    browser.close();
    const name = dirPath.split("/").filter(Boolean).pop() ?? dirPath;
    if (!dialog.open) {
      editing = null;
      dTitle.textContent = "导入项目";
      dDesc.value = "";
      dError.classList.add("hidden");
      dialog.showModal();
    }
    dPath.value = dirPath;
    if (!dName.value.trim()) dName.value = name;
    dName.focus();
  }

  bCancelBtn.addEventListener("click", () => browser.close());
  bUpBtn.addEventListener("click", () => {
    if (currentDir?.parent) browseTo(currentDir.parent);
  });
  bPickBtn.addEventListener("click", () => {
    const target = currentDir?.path ?? bPathInput.value.trim();
    if (target) pickDir(target);
  });
  bPathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      browseTo(bPathInput.value.trim());
    }
  });
  bHidden.addEventListener("change", () => browseTo(currentDir?.path ?? bPathInput.value.trim()));

  // ---- 归属操作 ------------------------------------------------------------
  async function postAssociate(payload) {
    return apiSend("/api/ports/associate", "POST", payload);
  }

  async function linkPort(project, entry) {
    try {
      await postAssociate({
        port: entry.port,
        protocol: entry.protocol,
        projectId: project.id,
        purpose: entry.suggestion?.purpose || project.name,
      });
      await reload();
      setStatus(`已把 ${entry.protocol}/${entry.port} 关联到「${project.name}」`);
    } catch (error) {
      setStatus(`关联失败：${error?.message || error}`, true);
    }
  }

  async function unlinkPort(project, entry) {
    const claim = entry.claim;
    try {
      await postAssociate({ port: claim.port, protocol: claim.protocol, projectId: null });
      await reload();
      setStatus(`已解除 ${claim.protocol}/${claim.port} 与「${project.name}」的归属`);
    } catch (error) {
      setStatus(`解除失败：${error?.message || error}`, true);
    }
  }

  async function manualLink(project, protocol, port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setStatus("端口号必须是 1..65535 的整数", true);
      return;
    }
    try {
      await postAssociate({ port, protocol, projectId: project.id, purpose: project.name });
      await reload();
      setStatus(`已把 ${protocol}/${port} 关联到「${project.name}」`);
    } catch (error) {
      setStatus(`关联失败：${error?.message || error}`, true);
    }
  }

  async function removeProject(project) {
    if (!confirm(`删除项目「${project.name}」？\n关联端口的登记会保留，仅解除归属。`)) return;
    try {
      await apiSend(`/api/projects/${project.id}`, "DELETE");
      await reload();
      setStatus(`已删除项目「${project.name}」`);
    } catch (error) {
      setStatus(`删除失败：${error?.message || error}`, true);
    }
  }

  // ---- 绘制 ----------------------------------------------------------------
  function entriesFor(projectId) {
    return registry.entries.filter((e) => e.claim?.projectId === projectId);
  }

  function suggestionsFor(projectId) {
    return registry.entries.filter((e) => !e.claim && e.suggestion?.projectId === projectId);
  }

  function linkedChip(project, entry) {
    const claim = entry.claim;
    const running = entry.status !== "idle";
    return el("span", { class: "chip linked" }, [
      el("span", { class: "chip-key", text: `${claim.protocol}/${claim.port}` }),
      el("span", {
        class: "chip-purpose",
        text: claim.purpose,
        title: claim.description || claim.purpose,
      }),
      el("span", { class: `chip-flag ${running ? "on" : "off"}`, text: running ? "运行中" : "未运行" }),
      el("button", {
        class: "chip-x",
        title: "解除归属",
        text: "×",
        onclick: () => unlinkPort(project, entry),
      }),
    ]);
  }

  function suggestChip(project, entry) {
    const p = pickProc(entry);
    const hint = [p?.name, p?.cwd].filter(Boolean).join(" · ");
    return el("span", { class: "chip suggest" }, [
      el("span", { class: "chip-key", text: `${entry.protocol}/${entry.port}` }),
      el("span", { class: "chip-purpose", text: hint || entry.suggestion?.purpose || "", title: hint }),
      el("button", { class: "btn small primary", text: "关联", onclick: () => linkPort(project, entry) }),
    ]);
  }

  function assocRow(label, items, emptyText) {
    const box = el("div", { class: "assoc-items" });
    if (items.length) for (const item of items) box.append(item);
    else box.append(el("span", { class: "muted", text: emptyText }));
    return el("div", { class: "assoc" }, [el("span", { class: "assoc-label", text: label }), box]);
  }

  function manualRow(project) {
    const proto = el(
      "select",
      { class: "dlg-input mini" },
      PROTOCOLS.map((p) => el("option", { value: p, text: p })),
    );
    const portInput = el("input", {
      class: "dlg-input mini",
      type: "number",
      min: "1",
      max: "65535",
      placeholder: "端口号",
    });
    const btn = el("button", { class: "btn small", text: "关联" });
    btn.addEventListener("click", () => manualLink(project, proto.value, Number(portInput.value)));
    return el("div", { class: "assoc" }, [
      el("span", { class: "assoc-label", text: "手动关联" }),
      el("div", { class: "assoc-items" }, [proto, portInput, btn]),
    ]);
  }

  function projectCard(project) {
    const head = el("div", { class: "proj-head" }, [
      el("div", { class: "proj-title" }, [
        (() => {
          const h = el("h3", { text: project.name });
          h.append(el("span", { class: "proj-id muted", text: `#${project.id}` }));
          return h;
        })(),
        project.path
          ? el("div", { class: "proj-path", text: project.path })
          : el("div", { class: "proj-path muted", text: "（未设置目录：无法按进程工作目录自动归属）" }),
      ]),
      el("div", { class: "row-actions" }, [
        el("button", { class: "btn small", text: "编辑", onclick: () => openEditor(project) }),
        el("button", { class: "btn small danger", text: "删除", onclick: () => removeProject(project) }),
      ]),
    ]);

    const body = el("div", { class: "proj-body" });
    if (project.description) body.append(el("p", { class: "proj-desc", text: project.description }));
    body.append(
      assocRow(
        "已关联端口",
        entriesFor(project.id).map((e) => linkedChip(project, e)),
        "暂无。可在「端口」页登记，或从下方建议/手动关联。",
      ),
    );
    body.append(
      assocRow(
        "建议关联",
        suggestionsFor(project.id).map((e) => suggestChip(project, e)),
        "无（进程目录未匹配到本项目的监听端口）。",
      ),
    );
    body.append(manualRow(project));

    return el("section", { class: "project" }, [head, body]);
  }

  function drawCards() {
    const linked = registry.entries.filter((e) => e.claim?.projectId != null);
    const unclaimed = registry.stats?.unclaimed ?? registry.entries.filter((e) => e.status === "unclaimed").length;
    const noPath = projects.filter((p) => !p.path).length;
    clear(cardsHost);
    cardsHost.append(
      cards([
        { label: "项目", value: projects.length },
        { label: "已关联端口", value: linked.length, hint: "归属明确" },
        { label: "待归属端口", value: unclaimed, hint: "未登记监听" },
        { label: "未设目录", value: noPath, hint: "无法自动归属" },
      ]),
    );
  }

  function draw() {
    const q = filter.value.trim().toLowerCase();
    clear(listHost);

    if (!projects.length) {
      listHost.append(
        el("p", { class: "muted", text: "还没有项目。点击上方「+ 新建项目」开始登记。" }),
      );
      return;
    }

    const visible = projects.filter((p) => {
      if (!q) return true;
      return [p.name, p.path, p.description].filter(Boolean).join(" ").toLowerCase().includes(q);
    });
    if (!visible.length) {
      listHost.append(el("p", { class: "muted", text: "没有匹配的项目。" }));
      return;
    }
    for (const p of visible) listHost.append(projectCard(p));
  }

  async function reload() {
    await loadAll();
    drawCards();
    draw();
  }

  const newBtn = el("button", { class: "btn primary", text: "+ 新建项目" });
  newBtn.addEventListener("click", () => openEditor(null));
  const importBtn = el("button", { class: "btn", text: "导入项目…", onclick: () => openBrowser() });
  filter.addEventListener("input", draw);

  clear(panel);
  panel.append(
    cardsHost,
    el("div", { class: "toolbar" }, [newBtn, importBtn, filter]),
    listHost,
    el("p", {
      class: "muted",
      text: "「目录」用于把进程的工作目录映射到项目，从而在「端口」页给出归属建议；也可用「导入项目」浏览本机目录。",
    }),
    dialog,
    browser,
  );

  drawCards();
  draw();
  setStatus("就绪");
}
