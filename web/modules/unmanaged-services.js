// unmanaged-services 模块视图：~/Service 下 systemd 不管的常驻服务。
//
// 一个页面回答一个问题：
//   ① ~/Service 下有哪些服务（候选是现扫的，不落库）；
//   ② 每一个怎么启动、在不在跑、听什么端口、配置在哪 —— 全部由证据现推；
//   ③ 我记过备注 / 启动方式 / 归属没有 —— 这部分才落库。
//
// 只读观察：本模块**不启停**服务（启停归「服务与单元」页）。
//
// 契约：GET  /api/unmanaged-services/{inventory,item?path=&size=1}
//       POST /api/unmanaged-services/associate
//       DELETE /api/unmanaged-services/record?path=
import { api, apiSend, el, clear, setStatus, cards, loadStyle, bytesToHuman } from "/lib.js";

const STATE_LABEL = { running: "运行中", stopped: "已停止", unknown: "没线索" };
const STATE_HINT = {
  running: "此刻有进程在跑（进程的 exe / cwd 落在服务目录内）",
  stopped: "没在跑，但探测到了启动入口",
  unknown: "没在跑、也没探测到启动入口 —— 需要你亲眼看看",
};
const STATE_FILTERS = [
  ["all", "全部状态"],
  ["running", "运行中"],
  ["stopped", "已停止"],
  ["unknown", "没线索"],
];
const RECORD_FILTERS = [
  ["all", "全部"],
  ["pending", "待确认"],
  ["recorded", "已记录"],
];
const ENTRY_KIND_LABEL = { shell: "脚本", python: "Python", npm: "npm", docker: "容器", exec: "可执行" };

const MAX_ROWS = 400;

let projects = [];

export async function render(panel) {
  await loadStyle("/modules/unmanaged-services.css");
  clear(panel);

  const cardsHost = el("div", { class: "cards-host" });
  const noteHost = el("div", { class: "us-notes" });
  const intro = el("p", {
    class: "muted",
    text:
      "~/Service 下 systemd 不管、也没被 pacman 包托管的常驻服务（消费者是**别的程序**）。" +
      "本页只读观察，不启停服务；要启停请去「服务与单元」页。",
  });
  const toolbar = el("div", { class: "toolbar" });
  const tableHost = el("div", { class: "table-host" });
  const rootsHost = el("div", { class: "us-roots" });
  panel.append(cardsHost, intro, noteHost, toolbar, tableHost, rootsHost);

  const search = el("input", { class: "filter", type: "search", placeholder: "按名称 / 路径 / 启动方式 / 备注过滤…" });
  const stateSel = select(STATE_FILTERS, "all");
  const recordSel = select(RECORD_FILTERS, "all");
  const refresh = el("button", { class: "btn", text: "重新扫描" });
  toolbar.append(search, stateSel, recordSel, refresh);

  let data = null;

  function note(text, isError = false) {
    clear(noteHost);
    noteHost.append(el("p", { class: isError ? "alert warn" : "alert us-ok", text }));
  }

  async function reload() {
    data = await api("/api/unmanaged-services/inventory");
    drawCards();
    draw();
    drawRoots();
  }

  function drawCards() {
    const stats = data.stats;
    clear(cardsHost);
    cardsHost.append(
      cards([
        { label: "服务总数", value: stats.total, hint: `扫了 ${data.roots.filter((r) => r.exists).length} 个根` },
        { label: "运行中", value: stats.running, hint: "此刻有进程在跑" },
        { label: "已停止", value: stats.stopped, hint: "有启动入口，没在跑" },
        { label: "没线索", value: stats.unknown, hint: "没在跑、也没探测到入口" },
        { label: "待确认", value: stats.pending, hint: `已记录 ${stats.recorded} 个` },
      ]),
    );
  }

  function matched() {
    const state = stateSel.value;
    const rec = recordSel.value;
    const query = search.value.trim().toLowerCase();
    return data.items.filter((item) => {
      if (state !== "all" && item.state !== state) return false;
      if (rec === "pending" && item.recorded) return false;
      if (rec === "recorded" && !item.recorded) return false;
      if (query) {
        const haystack = `${item.name} ${item.path} ${item.reason} ${item.note} ${
          item.entrypoints.map((e) => e.command).join(" ")
        }`;
        if (!haystack.toLowerCase().includes(query)) return false;
      }
      return true;
    });
  }

  function draw() {
    clear(tableHost);
    const rows = matched();
    if (!rows.length) {
      tableHost.append(
        el("p", { class: "muted", text: "没有匹配的服务 —— 换个筛选看看。" }),
      );
      return;
    }
    const shown = rows.slice(0, MAX_ROWS);
    const tbody = el("tbody");
    for (const item of shown) tbody.append(row(item));

    tableHost.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [
          el("tr", {}, ["服务", "状态", "启动方式", "端口", "运行时 / 配置", "备注", "操作"].map((h) => el("th", { text: h }))),
        ]),
        tbody,
      ]),
    );
    if (rows.length > shown.length) {
      tableHost.append(
        el("p", { class: "muted", text: `共匹配 ${rows.length} 个，只显示前 ${shown.length} 个 —— 请用筛选缩小范围。` }),
      );
    }
  }

  function row(item) {
    return el("tr", { class: item.running ? "us-row-running" : "" }, [
      el("td", {}, [nameCell(item)]),
      el("td", {}, [stateCell(item)]),
      el("td", {}, [entriesCell(item)]),
      el("td", {}, [portsCell(item)]),
      el("td", {}, [runtimeCell(item)]),
      el("td", {}, [noteCell(item)]),
      el("td", {}, [el("button", { class: "btn small", text: "详情", onclick: () => showDetail(item) })]),
    ]);
  }

  function nameCell(item) {
    return el("div", { class: "us-name" }, [
      el("button", { class: "linkish", text: item.name, title: "查看详情", onclick: () => showDetail(item) }),
      el("div", { class: "us-path muted mono", text: item.path }),
    ]);
  }

  function stateCell(item) {
    return el("div", { class: "us-state" }, [
      el("span", { class: `us-pill s-${item.state}`, text: STATE_LABEL[item.state] ?? item.state, title: item.reason }),
    ]);
  }

  function entriesCell(item) {
    if (!item.entrypoints.length) {
      return el("span", { class: "muted", text: item.startHint ? "（见备注的启动方式）" : "（未探测到）" });
    }
    const box = el("div", { class: "us-entries" });
    // 优先展示"像启动入口"的；没有就展示前两个
    const sorted = [...item.entrypoints].sort((a, b) => Number(b.likely) - Number(a.likely));
    for (const entry of sorted.slice(0, 2)) {
      box.append(
        el("div", { class: "us-entry" }, [
          el("span", { class: `us-tag k-${entry.kind}`, text: ENTRY_KIND_LABEL[entry.kind] ?? entry.kind }),
          el("span", { class: "mono", text: entry.command }),
        ]),
      );
    }
    if (item.entrypoints.length > 2) {
      box.append(el("span", { class: "muted", text: `还有 ${item.entrypoints.length - 2} 个…` }));
    }
    return box;
  }

  function portsCell(item) {
    if (!item.ports.length) return el("span", { class: "muted", text: "—" });
    return el(
      "div",
      { class: "us-chips" },
      item.ports.map((p) => el("span", { class: "chip", text: `${p.port}/${p.protocol}` })),
    );
  }

  function runtimeCell(item) {
    const box = el("div", { class: "us-runtime" });
    if (item.runtime.hasVenv) {
      box.append(
        el("span", { class: "us-badge", text: "venv", title: `虚拟环境：${item.runtime.venvs.join("、")}` }),
      );
    }
    const extras = [...item.manifests, ...item.configs];
    if (extras.length) {
      box.append(
        el("span", {
          class: "muted mono",
          text: extras.slice(0, 3).join("  ") + (extras.length > 3 ? `  +${extras.length - 3}` : ""),
          title: `依赖清单：${item.manifests.join("、") || "无"}\n配置文件：${item.configs.join("、") || "无"}`,
        }),
      );
    }
    if (!item.runtime.hasVenv && !extras.length) box.append(el("span", { class: "muted", text: "—" }));
    return box;
  }

  function noteCell(item) {
    return el("div", { class: "us-note" }, [
      item.note ? el("div", { text: item.note, title: item.note }) : el("span", { class: "muted", text: "未记录" }),
      item.projectName ? el("div", { class: "muted", text: `→ 项目 ${item.projectName}` }) : null,
    ]);
  }

  function drawRoots() {
    clear(rootsHost);
    const existing = data.roots.filter((root) => root.exists);
    const missing = data.roots.filter((root) => !root.exists);
    rootsHost.append(
      el("h2", { text: "扫描范围（白名单 · 有界 · 只列一层，不递归）" }),
      el("p", {
        class: "muted",
        text: `已扫 ${existing.length} 个根：${existing.map((r) => r.label).join("、") || "（无）"}`,
      }),
    );
    if (missing.length) {
      rootsHost.append(el("p", { class: "muted", text: `本机不存在（跳过）：${missing.map((r) => r.label).join("、")}` }));
    }
    for (const warning of data.warnings) {
      rootsHost.append(el("p", { class: "alert warn", text: warning }));
    }
    rootsHost.append(
      el("p", {
        class: "muted",
        text: "可用 SYSMGR_UNMANAGED_SERVICE_ROOTS（冒号分隔的绝对路径）整体替换白名单根。",
      }),
    );
  }

  // ---- 详情对话框 ----------------------------------------------------------
  const dlgTitle = el("h3");
  const dlgBody = el("div", { class: "us-detail" });
  const dlgClose = el("button", { class: "btn", text: "关闭" });
  const dlg = el("dialog", { class: "editor us-dlg" }, [dlgTitle, dlgBody, el("div", { class: "dlg-actions" }, [dlgClose])]);
  dlgClose.addEventListener("click", () => dlg.close());

  async function showDetail(item) {
    dlgTitle.textContent = item.name;
    clear(dlgBody);
    dlgBody.append(el("p", { class: "muted", text: "加载中…" }));
    dlg.showModal();
    let detail;
    try {
      detail = await api(`/api/unmanaged-services/item?path=${encodeURIComponent(item.path)}`);
    } catch (error) {
      clear(dlgBody);
      dlgBody.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
      return;
    }
    clear(dlgBody);
    dlgBody.append(detailView(detail));
  }

  function detailView(detail) {
    const item = detail.item;
    const box = el("div", {});

    box.append(
      el("div", { class: "us-detail-head" }, [
        el("span", { class: `us-pill s-${item.state}`, text: STATE_LABEL[item.state] ?? item.state }),
        el("span", { class: "muted", text: item.reason }),
      ]),
    );

    const sizeDd = el("dd", { text: detail.sizeBytes === null ? "（点「计算大小」）" : bytesToHuman(detail.sizeBytes) });
    box.append(
      dl([
        ["路径", item.path],
        ["运行状态", item.running ? "运行中" : "未运行"],
        ["监听端口", item.ports.length ? item.ports.map((p) => `${p.port}/${p.protocol}（${p.scope ?? "?"}）`).join("、") : "（无）"],
        ["虚拟环境", item.runtime.hasVenv ? item.runtime.venvs.join("、") : "（无）"],
        ["依赖清单", item.manifests.length ? item.manifests.join("、") : "（无）"],
        ["配置文件", item.configs.length ? item.configs.join("、") : "（无）"],
        ["占用空间", sizeDd],
        ["归属项目", item.projectName ?? "（无）"],
        ["顶层条目", `${item.entries} 项`],
      ]),
    );

    box.append(
      el("div", { class: "us-inline-actions" }, [
        el("button", {
          class: "btn small",
          text: detail.sizeBytes === null ? "计算大小" : "重新计算大小",
          title: "对目录跑 du —— 大的服务目录可能要几秒，所以不参与扫描",
          onclick: async (event) => {
            const button = event.target;
            button.disabled = true;
            button.textContent = "计算中…";
            try {
              const fresh = await api(`/api/unmanaged-services/item?path=${encodeURIComponent(item.path)}&size=1`);
              sizeDd.textContent = bytesToHuman(fresh.sizeBytes);
              button.textContent = "重新计算大小";
              note(`${item.name}：占用 ${bytesToHuman(fresh.sizeBytes)}`);
            } catch (error) {
              button.textContent = "计算大小";
              note(`计算失败：${error?.message || error}`, true);
            } finally {
              button.disabled = false;
            }
          },
        }),
      ]),
    );

    box.append(el("h4", { text: `启动方式（${item.entrypoints.length}）` }));
    if (item.startHint) {
      box.append(el("p", { class: "us-hint" }, [el("span", { class: "us-tag", text: "手填" }), el("span", { class: "mono", text: item.startHint })]));
    }
    if (!item.entrypoints.length && !item.startHint) {
      box.append(el("p", { class: "muted", text: "没有探测到启动入口 —— 可以在下面手填启动方式。" }));
    }
    for (const entry of item.entrypoints) {
      box.append(
        el("div", { class: "us-entry" }, [
          el("span", { class: `us-tag k-${entry.kind}`, text: ENTRY_KIND_LABEL[entry.kind] ?? entry.kind }),
          el("span", { class: "mono", text: entry.command }),
          entry.likely ? el("span", { class: "us-badge", text: "像入口" }) : null,
        ]),
      );
    }

    if (item.sample.length) {
      box.append(el("h4", { text: "顶层内容" }));
      box.append(el("div", { class: "us-chips" }, item.sample.map((name) => el("span", { class: "chip", text: name }))));
    }

    if (detail.nameClashProjects.length) {
      box.append(el("h2", { text: "同名项目提醒" }));
      for (const project of detail.nameClashProjects) {
        box.append(
          el("p", {
            class: "alert warn",
            text: `已登记项目「${project.name}」的目录是 ${project.path ?? "（未设）"} —— 这个服务也许就是从那个项目来的，是不是只有你知道。`,
          }),
        );
      }
    }

    // ---- 备注 / 启动方式 / 归属 ----
    box.append(el("h4", { text: "备注 / 启动方式 / 归属项目" }));
    const noteInput = el("textarea", { class: "dlg-input", rows: "3", placeholder: "这个服务干嘛用的、由谁连它…" });
    noteInput.value = item.note;
    const hintInput = el("input", { class: "dlg-input", type: "text", placeholder: "自动探测不到时，写下启动命令" });
    hintInput.value = item.startHint;

    const projectSel = el("select", { class: "gselect" });
    projectSel.append(el("option", { value: "", text: "（不归属任何项目）" }));
    for (const project of projects) {
      projectSel.append(el("option", { value: String(project.id), text: project.name }));
    }
    projectSel.value = item.projectId === null ? "" : String(item.projectId);

    const save = el("button", {
      class: "btn primary",
      text: "保存",
      onclick: async () => {
        save.disabled = true;
        try {
          await apiSend("/api/unmanaged-services/associate", "POST", {
            path: item.path,
            note: noteInput.value,
            startHint: hintInput.value,
            projectId: projectSel.value === "" ? null : Number(projectSel.value),
          });
          note(`${item.name}：已保存`);
          await reload();
          dlg.close();
        } catch (error) {
          note(`保存失败：${error?.message || error}`, true);
        } finally {
          save.disabled = false;
        }
      },
    });

    box.append(
      el("label", { class: "field" }, [el("span", { text: "备注" }), noteInput]),
      el("label", { class: "field" }, [el("span", { text: "启动方式" }), hintInput]),
      el("label", { class: "field" }, [el("span", { text: "归属项目" }), projectSel]),
      el("div", { class: "us-detail-actions" }, [
        save,
        el("button", {
          class: "btn danger",
          text: "清除记录",
          title: "只删库里的备注/启动方式/归属，不动磁盘、不动服务",
          onclick: async () => {
            try {
              await apiSend(`/api/unmanaged-services/record?path=${encodeURIComponent(item.path)}`, "DELETE");
              note(`${item.name}：记录已清除`);
              await reload();
              dlg.close();
            } catch (error) {
              note(`清除失败：${error?.message || error}`, true);
            }
          },
        }),
      ]),
    );
    return box;
  }

  // ---- 事件 ------------------------------------------------------------------
  search.addEventListener("input", draw);
  stateSel.addEventListener("change", draw);
  recordSel.addEventListener("change", draw);
  refresh.addEventListener("click", async () => {
    setStatus("重新扫描…");
    try {
      await reload();
      note("已重新扫描");
    } catch (error) {
      note(`扫描失败：${error?.message || error}`, true);
    } finally {
      setStatus("就绪");
    }
  });

  panel.append(dlg);

  try {
    projects = (await api("/api/projects")).items;
  } catch {
    projects = [];
  }

  await reload();
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function select(options, value) {
  const node = el("select", { class: "gselect" });
  for (const [val, label] of options) node.append(el("option", { value: val, text: label }));
  node.value = value;
  return node;
}

/** 定义列表。`value` 是字符串时生成一个 `dd`；是元素时**直接当作 `dd` 用**（便于原地更新）。 */
function dl(pairs) {
  const node = el("dl", { class: "us-props" });
  for (const [key, value] of pairs) {
    node.append(el("dt", { text: key }));
    node.append(typeof value === "string" ? el("dd", { text: value }) : value);
  }
  return node;
}
