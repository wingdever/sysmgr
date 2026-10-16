// unmanaged 模块视图：pacman 之外的软件 —— 谁在管它、我确认过吗。
//
// 一个页面回答一个问题：
//   ① 这台机器上还有哪些软件 **pacman 不认识**（候选是现扫的，不落库）；
//   ② 每一个到底归谁管（pacman / 你的项目 / npm·pipx·uv / 没人）—— 由证据决定，不按目录名猜；
//   ③ 我确认过吗（保留 / 待清理 / 备注 / 归属项目）—— 这部分才落库。
//
// 契约：GET  /api/unmanaged/{inventory,item?path=}
//       POST /api/unmanaged/{verdict,associate,register-project}
//       DELETE /api/unmanaged/record?path=
import { api, apiSend, el, clear, setStatus, cards, loadStyle, bytesToHuman } from "/lib.js";

const KIND_LABEL = {
  unmanaged: "未托管",
  pacman: "pacman",
  project: "项目",
  toolchain: "管理器",
  venv: "虚拟环境",
  linkfarm: "入口目录",
};

const KIND_HINT = {
  unmanaged: "pacman 不认识，也没发现其它管理器",
  pacman: "已由 pacman 包拥有（含 AUR 外部包）→ 去「软件包」看",
  project: "位于你已登记的项目目录内 → 去「项目」看",
  toolchain: "由 npm / pipx / uv 等别的包管理器管理",
  venv: "Python 虚拟环境：属「环境」不属「软件」；不可搬动（写死了绝对路径），删了可重建",
  linkfarm: "内容是符号链接的入口目录，不是软件本体",
};

const KIND_FILTERS = [
  ["unmanaged", "仅未托管"],
  ["all", "全部类型"],
  ["toolchain", "管理器"],
  ["venv", "虚拟环境"],
  ["linkfarm", "入口目录"],
  ["project", "项目"],
  ["pacman", "pacman"],
];

const VERDICT_FILTERS = [
  ["pending", "未确认"],
  ["all", "全部结论"],
  ["keep", "保留"],
  ["cleanup", "待清理"],
  ["done", "已确认"],
];

const FORM_LABEL = { dir: "目录", file: "文件", exec: "可执行" };

/** 单次渲染的行数上限。 */
const MAX_ROWS = 400;

/** 项目清单（与 projects 模块共用同一接口），供"归属项目"下拉使用。 */
let projects = [];

export async function render(panel) {
  await loadStyle("/modules/unmanaged.css");
  clear(panel);

  const cardsHost = el("div", { class: "cards-host" });
  const noteHost = el("div", { class: "um-notes" });
  const toolbar = el("div", { class: "toolbar" });
  const tableHost = el("div", { class: "table-host" });
  const rootsHost = el("div", { class: "um-roots" });
  panel.append(cardsHost, noteHost, toolbar, tableHost, rootsHost);

  const search = el("input", { class: "filter", type: "search", placeholder: "按名称 / 路径 / 归类依据过滤…" });
  const kindSel = select(KIND_FILTERS, "unmanaged");
  const verdictSel = select(VERDICT_FILTERS, "pending");
  const runningOnly = el("label", { class: "toggle" }, [
    el("input", { type: "checkbox" }),
    el("span", { text: "只看运行中" }),
  ]);
  const refresh = el("button", { class: "btn", text: "重新扫描" });
  toolbar.append(search, kindSel, verdictSel, runningOnly, refresh);

  let data = null;

  function note(text, isError = false, keep = false) {
    if (!keep) clear(noteHost);
    noteHost.append(el("p", { class: isError ? "alert warn" : "alert um-ok", text }));
  }

  async function reload() {
    data = await api("/api/unmanaged/inventory");
    drawCards();
    draw();
    drawRoots();
  }

  function drawCards() {
    const stats = data.stats;
    clear(cardsHost);
    cardsHost.append(
      cards([
        {
          label: "未托管候选",
          value: stats.pending,
          hint: `共 ${stats.unmanaged} 个待你判断`,
        },
        { label: "已确认保留", value: stats.keep, hint: "我确认还要用" },
        { label: "标记待清理", value: stats.cleanup, hint: "sysmgr 不会替你删文件" },
        {
          label: "已排出",
          value: stats.excluded,
          hint: "pacman / 项目 / 其它管理器",
        },
        { label: "扫描候选总数", value: stats.total, hint: `扫了 ${data.roots.filter((r) => r.exists).length} 个白名单根` },
      ]),
    );
  }

  function matched() {
    const kind = kindSel.value;
    const verdict = verdictSel.value;
    const query = search.value.trim().toLowerCase();
    const onlyRunning = runningOnly.querySelector("input").checked;

    return data.items.filter((item) => {
      if (kind !== "all" && item.kind !== kind) return false;
      if (verdict === "pending" && item.recorded) return false;
      if (verdict === "done" && !item.recorded) return false;
      if (verdict === "keep" && item.verdict !== "keep") return false;
      if (verdict === "cleanup" && item.verdict !== "cleanup") return false;
      if (onlyRunning && !item.running) return false;
      if (query) {
        const haystack = `${item.name} ${item.path} ${item.reason} ${item.owner ?? ""} ${item.version ?? ""}`;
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
        el("p", {
          class: "muted",
          text:
            verdictSel.value === "pending"
              ? "没有待确认的候选了 —— 换个「结论」筛选看看全部。"
              : "没有匹配的候选。",
        }),
      );
      return;
    }
    const shown = rows.slice(0, MAX_ROWS);
    const tbody = el("tbody");
    for (const item of shown) tbody.append(row(item));

    tableHost.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [
          el("tr", {}, ["软件", "类型", "版本", "内容", "结论", "操作"].map((h) => el("th", { text: h }))),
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
    return el("tr", { class: item.running ? "um-row-running" : "" }, [
      el("td", {}, [nameCell(item)]),
      el("td", {}, [kindCell(item)]),
      el("td", {}, [
        item.version
          ? el("span", { class: "mono", text: `v${item.version}`, title: `来自 ${item.versionSource}` })
          : el("span", { class: "muted", text: "—" }),
      ]),
      el("td", {}, [contentCell(item)]),
      el("td", {}, [verdictCell(item)]),
      el("td", {}, [actionCell(item)]),
    ]);
  }

  function nameCell(item) {
    return el("div", { class: "um-name" }, [
      el("button", { class: "linkish", text: item.name, title: "查看详情", onclick: () => showDetail(item) }),
      el("div", { class: "um-path muted mono", text: item.path, title: `${item.source} · ${item.reason}` }),
      item.entrypoints.length
        ? el("span", {
            class: "um-badge",
            text: `入口×${item.entrypoints.length}`,
            title: item.entrypoints.map((p) => p.path).join("\n"),
          })
        : null,
      item.content?.looksLikeSource
        ? el("span", {
            class: "um-badge warn",
            text: "疑似源码",
            title: `可能是你自己写的代码（命中：${item.content.sourceMarkers.join("、")}）`,
          })
        : null,
      item.content?.isVenv
        ? el("span", { class: "um-badge", text: "虚拟环境", title: "本目录就是一个 Python 虚拟环境（pyvenv.cfg）" })
        : null,
      item.content?.containsVenv && !item.content?.isVenv
        ? el("span", { class: "um-badge", text: "含虚拟环境", title: "里面有 Python 虚拟环境（某个子目录含 pyvenv.cfg）" })
        : null,
      item.running ? el("span", { class: "um-badge on", text: "运行中" }) : null,
    ]);
  }

  function kindCell(item) {
    return el("div", { class: "um-kind" }, [
      el("span", { class: `um-pill k-${item.kind}`, text: KIND_LABEL[item.kind] ?? item.kind, title: item.reason }),
      item.owner ? el("div", { class: "um-owner muted mono", text: item.owner }) : null,
    ]);
  }

  function contentCell(item) {
    if (!item.content) return el("span", { class: "muted", text: FORM_LABEL[item.form] ?? "—" });
    const box = el("div", { class: "um-content" });
    box.append(el("span", { class: "muted", text: `${item.content.entries} 项` }));
    if (item.content.sample.length) {
      box.append(
        el("div", { class: "um-sample muted mono", text: item.content.sample.slice(0, 4).join("  "), title: item.content.sample.join("\n") }),
      );
    }
    return box;
  }

  function verdictCell(item) {
    if (item.verdict === "keep") return el("span", { class: "um-pill v-keep", text: "保留" });
    if (item.verdict === "cleanup") return el("span", { class: "um-pill v-cleanup", text: "待清理" });
    if (item.recorded) return el("span", { class: "um-pill v-note", text: "有记录", title: item.note });
    return el("span", { class: "muted", text: "未确认" });
  }

  function actionCell(item) {
    const box = el("div", { class: "row-actions" });
    box.append(btn("保留", () => setVerdict(item, "keep")));
    box.append(btn("待清理", () => setVerdict(item, "cleanup")));
    if (item.recorded) box.append(btn("撤销", () => setVerdict(item, null)));
    if (item.form === "dir") box.append(btn("登记为项目", () => registerProject(item)));
    return box;
  }

  function btn(label, onclick, cls = "") {
    return el("button", { class: `btn small${cls}`, text: label, onclick });
  }

  async function setVerdict(item, verdict) {
    setStatus(`${item.name} …`);
    try {
      await apiSend("/api/unmanaged/verdict", "POST", { path: item.path, verdict });
      const label = verdict === "keep" ? "保留" : verdict === "cleanup" ? "待清理" : "撤销确认";
      note(`${item.name}：${label}已记录${
        verdict === "cleanup" ? "（sysmgr 不会替你删文件——删不删、怎么删由你决定）" : ""
      }`);
      await reload();
    } catch (error) {
      note(`${item.name} 操作失败：${error?.message || error}`, true);
    } finally {
      setStatus("就绪");
    }
  }

  function drawRoots() {
    clear(rootsHost);
    const existing = data.roots.filter((root) => root.exists);
    const missing = data.roots.filter((root) => !root.exists);
    rootsHost.append(
      el("h2", { text: `扫描范围（白名单 · 有界 · 只列一层，不递归）` }),
      el("p", {
        class: "muted",
        text: `已扫 ${existing.length} 个根：${existing.map((r) => r.label).join("、")}`,
      }),
    );
    if (missing.length) {
      rootsHost.append(
        el("p", { class: "muted", text: `本机不存在（跳过）：${missing.map((r) => r.label).join("、")}` }),
      );
    }
    if (data.warnings.length) {
      for (const warning of data.warnings) rootsHost.append(el("p", { class: "alert warn", text: warning }));
    }
    rootsHost.append(
      el("p", {
        class: "muted",
        text: "可用 SYSMGR_UNMANAGED_ROOTS（冒号分隔的绝对路径）整体替换白名单根。",
      }),
    );
  }

  // ---- 详情对话框 ----------------------------------------------------------
  const dlgTitle = el("h3");
  const dlgBody = el("div", { class: "um-detail" });
  const dlgClose = el("button", { class: "btn", text: "关闭" });
  const dlg = el("dialog", { class: "editor um-dlg" }, [
    dlgTitle,
    dlgBody,
    el("div", { class: "dlg-actions" }, [dlgClose]),
  ]);
  dlgClose.addEventListener("click", () => dlg.close());

  async function showDetail(item) {
    dlgTitle.textContent = item.name;
    clear(dlgBody);
    dlgBody.append(el("p", { class: "muted", text: "加载中…" }));
    dlg.showModal();
    let detail;
    try {
      detail = await api(`/api/unmanaged/item?path=${encodeURIComponent(item.path)}`);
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
      el("div", { class: "um-detail-head" }, [
        el("span", { class: `um-pill k-${item.kind}`, text: KIND_LABEL[item.kind] ?? item.kind }),
        el("span", { class: "muted", text: item.reason }),
      ]),
    );

    // "占用空间"要能原地更新（算大小是按需的），所以单独留一个 dd 引用
    const sizeDd = el("dd", {
      text: detail.sizeBytes === null ? "（点「计算大小」）" : bytesToHuman(detail.sizeBytes),
    });
    box.append(
      dl([
        ["路径", item.path],
        ["形式", FORM_LABEL[item.form] ?? item.form],
        ["来源", `白名单根 ${item.source}`],
        ["拥有者", item.owner ?? "（无主）"],
        ["版本", item.version ? `${item.version}（来自 ${item.versionSource}）` : "推不出来"],
        ["占用空间", sizeDd],
        ["结论", item.verdict === "keep" ? "保留" : item.verdict === "cleanup" ? "待清理" : "未确认"],
        ["归属项目", item.projectName ?? "（无）"],
        ["正在运行", item.running ? "是" : "否"],
      ]),
    );

    box.append(
      el("div", { class: "um-inline-actions" }, [
        el("button", {
          class: "btn small",
          text: detail.sizeBytes === null ? "计算大小" : "重新计算大小",
          title: "对目录跑 du —— 大的目录可能要几秒，所以不参与扫描",
          onclick: async (event) => {
            const button = event.target;
            button.disabled = true;
            button.textContent = "计算中…";
            try {
              const fresh = await api(
                `/api/unmanaged/item?path=${encodeURIComponent(item.path)}&size=1`,
              );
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

    if (item.content) {
      box.append(el("h4", { text: `内容（顶层 ${item.content.entries} 项）` }));
      box.append(el("div", { class: "um-chips" }, item.content.sample.map((name) => el("span", { class: "chip", text: name }))));
      if (item.content.sourceMarkers.length) {
        box.append(
          el("p", {
            class: "muted",
            text: `命中源码/仓库标记：${item.content.sourceMarkers.join("、")}——像源码仓库，但可能是别人的（比如 SDK 自带 .git）。`,
          }),
        );
      }
      if (item.content.isVenv) {
        box.append(
          el("p", {
            class: "muted",
            text: "本目录就是一个 Python 虚拟环境（顶层有 pyvenv.cfg）：它属于「环境」不属于「软件」——是某个软件/服务的运行时。删了可用 pip/uv 重建，但别搬动（bin/ 里的脚本写死了绝对路径）。",
          }),
        );
      } else if (item.content.containsVenv) {
        box.append(
          el("p", {
            class: "muted",
            text: "里面有 Python 虚拟环境（某个子目录含 pyvenv.cfg）—— 说明这个目录里放着「运行时环境」，判定时要连着环境一起看。",
          }),
        );
      }
    }

    box.append(el("h4", { text: `入口（${item.entrypoints.length}）` }));
    if (!item.entrypoints.length) {
      box.append(
        el("p", {
          class: "muted",
          text: "没有找到入口 —— PATH 里没有指向它的符号链接，也没有 .desktop 启动项。",
        }),
      );
    } else {
      for (const point of item.entrypoints) {
        box.append(
          el("div", { class: "um-entry" }, [
            el("span", { class: `um-badge${point.kind === "desktop" ? " on" : ""}`, text: point.kind === "desktop" ? "启动项" : "PATH" }),
            el("span", { class: "mono", text: point.path }),
            point.target && point.target !== point.path
              ? el("span", { class: "muted mono", text: `→ ${point.target}` })
              : null,
          ]),
        );
      }
    }

    if (detail.ports.length) {
      box.append(el("h4", { text: "正在监听的端口" }));
      box.append(
        el("div", { class: "um-chips" }, detail.ports.map((p) => el("span", { class: "chip", text: `${p.port}/${p.protocol}（${p.scope ?? "?"}）` }))),
      );
    }

    if (detail.nameClashProjects.length) {
      box.append(el("h2", { text: "同名项目提醒" }));
      for (const project of detail.nameClashProjects) {
        box.append(
          el("p", {
            class: "alert warn",
            text: `已登记项目「${project.name}」的目录是 ${project.path ?? "（未设）"}，与本候选的路径不同 —— 是不是同一个东西只有你知道。`,
          }),
        );
      }
    }

    // ---- 备注与归属 ----
    box.append(el("h4", { text: "备注 / 归属项目" }));
    const noteInput = el("textarea", { class: "dlg-input", rows: "3", placeholder: "这个软件干嘛用的、从哪下载的、更新地址…" });
    noteInput.value = item.note;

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
          await apiSend("/api/unmanaged/associate", "POST", {
            path: item.path,
            note: noteInput.value,
            projectId: projectSel.value === "" ? null : Number(projectSel.value),
          });
          note(`${item.name}：备注/归属已保存`);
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
      el("label", { class: "field" }, [el("span", { text: "归属项目" }), projectSel]),
      el("div", { class: "um-detail-actions" }, [
        save,
        el("button", { class: "btn", text: "保留", onclick: async () => { await setVerdict(item, "keep"); dlg.close(); } }),
        el("button", { class: "btn danger", text: "待清理", onclick: async () => { await setVerdict(item, "cleanup"); dlg.close(); } }),
        item.form === "dir"
          ? el("button", { class: "btn", text: "登记为项目", onclick: async () => { dlg.close(); await registerProject(item); } })
          : null,
        el("button", {
          class: "btn danger",
          text: "清除记录",
          title: "只删库里的结论/备注，不动磁盘",
          onclick: async () => {
            try {
              await apiSend(`/api/unmanaged/record?path=${encodeURIComponent(item.path)}`, "DELETE");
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

  // ---- 登记为项目 ----------------------------------------------------------
  const regTitle = el("h3", { text: "登记为项目" });
  const regName = el("input", { class: "dlg-input", type: "text" });
  const regDesc = el("textarea", { class: "dlg-input", rows: "3", placeholder: "这个项目是做什么的（可选）" });
  const regInfo = el("p", { class: "muted" });
  const regOk = el("button", { class: "btn primary", text: "登记" });
  const regCancel = el("button", { class: "btn", text: "取消" });
  const regDlg = el("dialog", { class: "editor" }, [
    regTitle,
    regInfo,
    el("label", { class: "field" }, [el("span", { text: "项目名" }), regName]),
    el("label", { class: "field" }, [el("span", { text: "说明" }), regDesc]),
    el("div", { class: "dlg-actions" }, [regCancel, regOk]),
  ]);
  regCancel.addEventListener("click", () => regDlg.close());

  let regTarget = null;
  async function registerProject(item) {
    regTarget = item;
    regName.value = item.name;
    regDesc.value = "";
    regInfo.textContent = `把 ${item.path} 登记为一个项目（写 project 表）。登记后它就不再是"未托管软件"，而是"你自己的项目"。`;
    regDlg.showModal();
  }

  regOk.addEventListener("click", async () => {
    if (!regTarget) return;
    regOk.disabled = true;
    try {
      const created = await apiSend("/api/unmanaged/register-project", "POST", {
        path: regTarget.path,
        name: regName.value.trim(),
        description: regDesc.value,
      });
      note(`${regTarget.name} 已登记为项目「${created.project.name}」`);
      regDlg.close();
      await reload();
    } catch (error) {
      note(`登记失败：${error?.message || error}`, true);
    } finally {
      regOk.disabled = false;
    }
  });

  // ---- 事件 ------------------------------------------------------------------
  search.addEventListener("input", draw);
  kindSel.addEventListener("change", draw);
  verdictSel.addEventListener("change", draw);
  runningOnly.querySelector("input").addEventListener("change", draw);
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

  panel.append(dlg, regDlg);

  // 归属项目的下拉需要项目清单（与 projects 模块共用同一个接口）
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
  const node = el("dl", { class: "um-props" });
  for (const [key, value] of pairs) {
    node.append(el("dt", { text: key }));
    node.append(typeof value === "string" ? el("dd", { text: value }) : value);
  }
  return node;
}
