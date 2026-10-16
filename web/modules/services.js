// services 模块视图：systemd 单元的观察与控制。
//
// 四个子页：
//  单元   —— 实时清单（系统+用户），失败置顶；点名字看详情，右侧按钮启停/启禁用
//  定时器 —— next/last 绝对时间，本页现算"还剩多久"
//  启动耗时 —— systemd-analyze 分阶段 + blame 排行
//  日志   —— journalctl 尾部（可留空看该范围全部日志）
//
// 契约：GET /api/services/{units,unit/:unit,timers,boot,logs}，写：POST /api/services/action。
// user 范围的写操作免 root（本进程直接跑 systemctl --user）；
// system 范围需要特权助手（未安装时按钮禁用并给出安装命令）。
import { api, apiSend, el, clear, setStatus, cards, loadStyle, bytesToHuman } from "/lib.js";

const SUBTABS = [
  { id: "units", title: "单元" },
  { id: "timers", title: "定时器" },
  { id: "boot", title: "启动耗时" },
  { id: "logs", title: "日志" },
];

const VERB_LABEL = {
  start: "启动",
  stop: "停止",
  restart: "重启",
  reload: "重载",
  enable: "设为自启",
  disable: "取消自启",
  "reset-failed": "重置失败",
};

/** 破坏性操作（系统范围）先确认——防误点，不是安全措施。 */
const CONFIRM_VERBS = new Set(["stop", "disable", "restart"]);

/** 单元类型筛选项（默认只看服务，避免 device/slice 噪声）。 */
const TYPE_FILTERS = [
  ["service", "服务"],
  ["socket", "套接字"],
  ["timer", "定时器"],
  ["target", "目标"],
  ["mount", "挂载"],
  ["device", "设备"],
  ["scope", "作用域"],
  ["", "全部类型"],
];

/** 单次渲染的行数上限（单元可达 900+，靠筛选缩小范围）。 */
const MAX_ROWS = 400;

// 模块内共享状态：最近一次加载的单元清单 + 助手可用性。
const cache = { units: [], agent: { available: false, socket: "", hint: "" } };

/** 由 render 注入的子页切换器（供"查看日志"跳转）。 */
let showSubtab = () => {};

export async function render(panel) {
  await loadStyle("/modules/services.css");
  clear(panel);

  const subnav = el("div", { class: "subtabs" });
  for (const tab of SUBTABS) {
    subnav.append(el("button", { class: "subtab", "data-id": tab.id, text: tab.title }));
  }
  const host = el("div", { class: "subhost" });
  panel.append(subnav, host);

  const views = { units: viewUnits, timers: viewTimers, boot: viewBoot, logs: viewLogs };

  async function show(id, arg) {
    for (const btn of subnav.querySelectorAll(".subtab")) {
      btn.classList.toggle("active", btn.dataset.id === id);
    }
    clear(host);
    host.append(el("p", { class: "muted", text: "加载中…" }));
    try {
      await views[id](host, arg);
      setStatus("就绪");
    } catch (error) {
      clear(host);
      host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
      setStatus("出错", true);
    }
  }

  showSubtab = show;
  subnav.addEventListener("click", (event) => {
    const btn = event.target.closest(".subtab");
    if (btn && btn.dataset.id) show(btn.dataset.id);
  });

  await show("units");
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function select(options, value) {
  const node = el("select", { class: "gselect" });
  for (const [val, label] of options) {
    node.append(el("option", { value: val, text: label, selected: val === value ? "" : null }));
  }
  node.value = value;
  return node;
}

function scopeLabel(scope) {
  return scope === "user" ? "用户" : "系统";
}

/** 单元状态药丸：失败 / 运行中（子状态） / 未运行（active）。 */
function statusPill(unit) {
  const cls = unit.failed ? "st-failed" : unit.on ? "st-on" : "st-off";
  const text = unit.failed ? "失败" : unit.on ? unit.sub : unit.active;
  return el("span", { class: `svc-pill ${cls}`, text, title: `load=${unit.load} active=${unit.active} sub=${unit.sub}` });
}

function fmtTime(ms) {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

function fmtDuration(ms) {
  if (ms === null || ms === undefined) return "—";
  const seconds = Math.round(Math.abs(ms) / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)} 小时`;
  return `${(seconds / 86400).toFixed(1)} 天`;
}

// ---------------------------------------------------------------------------
// 子页：单元
// ---------------------------------------------------------------------------

async function viewUnits(host, arg) {
  let data = await api("/api/services/units?scope=all");
  cache.units = data.items;
  cache.agent = data.agent;

  const scopeSel = select([["all", "全部"], ["system", "系统"], ["user", "用户"]], "all");
  const typeSel = select(TYPE_FILTERS, "service");
  const stateSel = select(
    [["all", "全部状态"], ["failed", "仅失败"], ["on", "运行中"], ["off", "未运行"], ["enabled", "开机自启"]],
    "failed",
  );
  const filter = el("input", { class: "filter", type: "search", placeholder: "按单元名 / 描述过滤…" });
  // 从别的子页跳过来时（如点定时器名 / 依赖项），直接定位到那个单元
  if (arg?.unit) {
    filter.value = arg.unit;
    stateSel.value = "all";
    typeSel.value = "";
    scopeSel.value = "all";
  }
  const refresh = el("button", { class: "btn", text: "刷新" });
  const cardsHost = el("div", { class: "cards-host" });
  const noteHost = el("div", { class: "svc-notes" });
  const tableHost = el("div", { class: "table-host" });

  /** 在表头上方给出一条操作回执。 */
  function note(text, isError = false, keep = false) {
    if (!keep) clear(noteHost);
    noteHost.append(el("p", { class: isError ? "alert warn" : "alert svc-ok", text }));
  }

  async function reload() {
    data = await api("/api/services/units?scope=all");
    cache.units = data.items;
    cache.agent = data.agent;
    drawCards();
    draw();
  }

  function drawCards() {
    const sys = data.perScope.system ?? {};
    const usr = data.perScope.user ?? {};
    clear(cardsHost);
    cardsHost.append(
      cards([
        { label: "系统单元", value: sys.total ?? 0, hint: `${sys.failed ?? 0} 失败 · ${sys.timers ?? 0} 定时器` },
        { label: "用户单元", value: usr.total ?? 0, hint: `${usr.failed ?? 0} 失败 · ${usr.transient ?? 0} 运行期` },
        { label: "运行中", value: data.counts.on ?? 0, hint: `共 ${data.counts.total ?? 0} 个` },
        { label: "失败", value: data.counts.failed ?? 0, hint: (data.counts.failed ?? 0) ? "需要处理" : "一切正常" },
        { label: "开机自启", value: data.counts.enabled ?? 0, hint: "单元文件 enabled" },
        {
          label: "特权助手",
          value: data.agent.available ? "已安装" : "未安装",
          hint: data.agent.available ? "系统级写操作可用" : "系统级写操作不可用",
        },
      ]),
    );
  }

  function matched() {
    const scope = scopeSel.value;
    const type = typeSel.value;
    const state = stateSel.value;
    const q = filter.value.trim().toLowerCase();
    return data.items.filter((unit) => {
      if (scope !== "all" && unit.scope !== scope) return false;
      if (type && unit.type !== type) return false;
      if (state === "failed" && !unit.failed) return false;
      if (state === "on" && !unit.on) return false;
      if (state === "off" && unit.on) return false;
      if (state === "enabled" && unit.fileState !== "enabled") return false;
      if (q && !`${unit.unit} ${unit.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function draw() {
    clear(tableHost);
    const rows = matched();
    if (!rows.length) {
      tableHost.append(el("p", { class: "muted", text: "没有匹配的单元。" }));
      return;
    }
    const shown = rows.slice(0, MAX_ROWS);
    const tbody = el("tbody");
    for (const unit of shown) {
      tbody.append(
        el("tr", { class: unit.failed ? "svc-row-failed" : "" }, [
          el("td", {}, [statusPill(unit)]),
          el("td", {}, [nameCell(unit)]),
          el("td", {}, [el("span", { class: "svc-type muted", text: unit.type || "—" })]),
          el("td", {}, [fileStateCell(unit)]),
          el("td", {}, [el("span", { class: "svc-desc", text: unit.description, title: unit.description })]),
          el("td", {}, [actionCell(unit)]),
        ]),
      );
    }
    tableHost.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [
          el("tr", {}, ["状态", "单元", "类型", "单元文件", "描述", "操作"].map((h) => el("th", { text: h }))),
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

  function nameCell(unit) {
    const box = el("div", { class: "svc-name" });
    box.append(
      el("button", {
        class: "linkish",
        text: unit.unit,
        title: "查看详情",
        onclick: () => showDetail(unit),
      }),
      el("span", { class: `svc-scope s-${unit.scope}`, text: scopeLabel(unit.scope) }),
    );
    // 运行期单元（无单元文件）与异常 load 状态才给徽标，避免设备单元满屏噪声
    if (unit.transient && unit.type !== "device" && unit.type !== "mount") {
      box.append(el("span", { class: "svc-badge", text: "运行期", title: "没有单元文件（systemd-run / 会话作用域等）" }));
    }
    if (unit.load !== "loaded") {
      box.append(el("span", { class: "svc-badge warn", text: unit.load }));
    }
    return box;
  }

  function fileStateCell(unit) {
    if (!unit.fileState) return el("span", { class: "muted", text: "—" });
    return el("span", { class: `svc-badge f-${unit.fileState}`, text: unit.fileState });
  }

  function actionCell(unit) {
    const box = el("div", { class: "row-actions" });
    const needsAgent = unit.scope === "system" && !data.agent.available;

    const add = (verb, label, danger = false) => {
      const btn = el("button", {
        class: `btn small${danger ? " danger" : ""}`,
        text: label,
        title: needsAgent
          ? data.agent.hint
          : `${label} ${unit.unit}（${scopeLabel(unit.scope)}范围，${unit.scope === "user" ? "免 root" : "经特权助手"}）`,
      });
      if (needsAgent) btn.disabled = true;
      btn.addEventListener("click", () => runAction(unit, verb, btn));
      box.append(btn);
    };

    if (unit.failed) add("reset-failed", "重置失败");
    if (unit.on) {
      add("restart", "重启");
      add("stop", "停止", true);
    } else if (!unit.failed && unit.load === "loaded") {
      add("start", "启动");
    }
    if (unit.fileState === "enabled") add("disable", "禁用");
    else if (unit.fileState === "disabled") add("enable", "启用");
    return box;
  }

  async function runAction(unit, verb, btn) {
    const label = VERB_LABEL[verb] ?? verb;
    if (CONFIRM_VERBS.has(verb) && unit.scope === "system") {
      if (!confirm(`确定要${label}系统单元 ${unit.unit} 吗？`)) return;
    }
    btn.disabled = true;
    setStatus(`${label} ${unit.unit} …`);
    try {
      const out = await apiSend("/api/services/action", "POST", {
        scope: unit.scope,
        unit: unit.unit,
        verb,
      });
      note(`${label} ${unit.unit} 已提交（${out.via === "agent" ? "特权助手" : "本进程"}，退出码 ${out.code}）`);
      if (out.stdout) note(out.stdout, false, true);
      if (out.stderr) note(out.stderr, true, true);
      if (out.note) note(out.note, true, true);
    } catch (error) {
      note(`${label} ${unit.unit} 失败：${error?.message || error}`, true);
    } finally {
      btn.disabled = false;
      setStatus("就绪");
      // systemd 用 --no-block：稍等一下再刷新，能看到状态变化
      setTimeout(() => reload().catch(() => {}), 700);
    }
  }

  // ---- 详情对话框 ----------------------------------------------------------
  const dlgTitle = el("h3");
  const dlgBody = el("div", { class: "svc-detail" });
  const dlgClose = el("button", { class: "btn", text: "关闭" });
  const dlg = el("dialog", { class: "editor svc-dlg" }, [
    dlgTitle,
    dlgBody,
    el("div", { class: "dlg-actions" }, [dlgClose]),
  ]);
  dlgClose.addEventListener("click", () => dlg.close());

  async function showDetail(unit) {
    dlgTitle.textContent = unit.unit;
    clear(dlgBody);
    dlgBody.append(el("p", { class: "muted", text: "加载中…" }));
    dlg.showModal();
    try {
      const detail = await api(`/api/services/unit/${encodeURIComponent(unit.unit)}?scope=${unit.scope}`);
      clear(dlgBody);
      dlgBody.append(detailView(unit, detail));
    } catch (error) {
      clear(dlgBody);
      dlgBody.append(el("p", { class: "alert warn", text: `读取详情失败：${error?.message || error}` }));
    }
  }

  function detailView(unit, detail) {
    const key = detail.key;
    const box = el("div");

    box.append(
      el("div", { class: "svc-detail-head" }, [
        statusPill(unit),
        el("span", { class: `svc-scope s-${unit.scope}`, text: scopeLabel(unit.scope) }),
        el("span", { class: "muted", text: key.Description ?? "" }),
      ]),
    );

    const dl = el("dl", { class: "svc-props" });
    const rows = [
      ["加载 / 活动 / 子状态", [key.LoadState, key.ActiveState, key.SubState].filter(Boolean).join(" / ")],
      ["单元文件状态", key.UnitFileState ?? (unit.transient ? "（无单元文件，运行期）" : "—")],
      ["结果", key.Result ?? "—"],
      ["片段路径", key.FragmentPath || "—"],
      ["来源路径", key.SourcePath || "—"],
      ["主进程 PID", key.MainPID ?? "—"],
      ["重启次数", key.NRestarts ?? "—"],
      ["内存当前值", formatBytesProp(key.MemoryCurrent)],
      ["任务数", key.TasksCurrent ?? "—"],
      ["启动时刻", key.ExecMainStartTimestamp || "—"],
      ["退出时刻", key.ExecMainExitTimestamp || "—"],
      ["运行用户 / 组", [key.User, key.Group].filter(Boolean).join(" / ") || "—"],
      ["工作目录", key.WorkingDirectory || "—"],
      ["Slice", key.Slice ?? "—"],
    ];
    for (const [label, value] of rows) {
      dl.append(el("dt", { text: label }), el("dd", { text: String(value) }));
    }
    box.append(dl);

    // 命令行与依赖关系
    const exec = (detail.props.ExecStart ?? []).filter((line) => line && line !== "…");
    if (exec.length) {
      box.append(el("h4", { text: "命令行" }));
      box.append(el("pre", { class: "svc-exec", text: exec.join("\n") }));
    }

    const depNames = ["Requires", "Wants", "After", "Before", "Conflicts", "TriggeredBy", "WantedBy", "RequiredBy"];
    const deps = el("div", { class: "svc-deps" });
    let anyDep = false;
    for (const name of depNames) {
      const values = (detail.props[name] ?? []).flatMap((value) => value.split(/\s+/)).filter(Boolean);
      if (!values.length) continue;
      anyDep = true;
      const row = el("div", { class: "svc-dep-row" }, [el("span", { class: "svc-dep-name", text: name })]);
      const chips = el("div", { class: "svc-chips" });
      for (const value of values) {
        if (value === "-") continue;
        chips.append(
          el("button", {
            class: "chip linkish",
            text: value,
            title: `在「单元」里定位 ${value}`,
            // 只切子页并填搜索框：**不要**在这里打开对话框，
            // 此刻本视图的 DOM 即将被清掉，旧闭包里的 dialog 已经脱离文档。
            onclick: () => {
              dlg.close();
              showSubtab("units", { unit: value });
            },
          }),
        );
      }
      row.append(chips);
      deps.append(row);
    }
    if (anyDep) {
      box.append(el("h4", { text: "依赖关系" }));
      box.append(deps);
    }

    // 原始属性（默认折叠）
    const rawToggle = el("button", { class: "btn small", text: "原始属性" });
    const rawPre = el("pre", { class: "svc-raw hidden" });
    rawToggle.addEventListener("click", () => {
      const hidden = rawPre.classList.toggle("hidden");
      rawToggle.textContent = hidden ? "原始属性" : "收起属性";
      if (!hidden && !rawPre.textContent) {
        rawPre.textContent = Object.entries(detail.props)
          .map(([k, values]) => values.map((v) => `${k}=${v}`).join("\n"))
          .join("\n");
      }
    });

    const actions = el("div", { class: "dlg-actions" }, [
      el("button", {
        class: "btn",
        text: "查看日志",
        onclick: () => {
          dlg.close();
          showSubtab("logs", { unit: unit.unit, scope: unit.scope });
        },
      }),
      rawToggle,
    ]);
    box.append(actions, rawPre);
    return box;
  }

  function formatBytesProp(value) {
    if (value === undefined) return "—";
    if (value === "[not set]" || value === "infinity") return value;
    const bytes = Number(value);
    return Number.isFinite(bytes) && bytes > 0 ? `${bytesToHuman(bytes)}（${bytes} B）` : "—";
  }

  for (const node of [scopeSel, typeSel, stateSel]) node.addEventListener("change", draw);
  filter.addEventListener("input", draw);
  refresh.addEventListener("click", () => reload().catch((error) => note(`刷新失败：${error.message}`, true)));

  clear(host);
  host.append(
    cardsHost,
    el("div", { class: "toolbar" }, [scopeSel, typeSel, stateSel, filter, refresh]),
    data.agent.available
      ? el("span")
      : el("p", { class: "alert warn", text: data.agent.hint }),
    noteHost,
    tableHost,
    el("p", {
      class: "muted",
      text: "状态实时来自 systemctl（`list-units`/`list-unit-files`），不经数据库。「运行期」表示没有单元文件（如 systemd-run 临时单元）。",
    }),
    el("p", {
      class: "muted",
      text: "用户范围的启停免 root，本进程直接执行 `systemctl --user`；系统范围经特权助手（root）转发，本进程绝不提权。",
    }),
    dlg,
  );

  drawCards();
  draw();
}

// ---------------------------------------------------------------------------
// 子页：定时器
// ---------------------------------------------------------------------------

async function viewTimers(host, _arg) {
  const scopeSel = select([["system", "系统"], ["user", "用户"]], "system");
  const tableHost = el("div", { class: "table-host" });
  const summary = el("p", { class: "muted" });

  async function draw() {
    clear(tableHost);
    summary.textContent = "加载中…";
    const data = await api(`/api/services/timers?scope=${scopeSel.value}`);
    const now = Date.now();
    summary.textContent = `共 ${data.items.length} 个定时器（${scopeLabel(scopeSel.value)}范围）`;
    if (!data.items.length) {
      tableHost.append(el("p", { class: "muted", text: "该范围没有定时器。" }));
      return;
    }
    const tbody = el("tbody");
    for (const timer of data.items) {
      const left = timer.nextMs === null ? null : timer.nextMs - now;
      const passed = timer.lastMs === null ? null : now - timer.lastMs;
      tbody.append(
        el("tr", {}, [
          el("td", { text: fmtTime(timer.nextMs) }),
          el("td", {}, [
            el("span", {
              class: left !== null && left < 0 ? "svc-pill st-failed" : "muted",
              text: left === null ? "—" : left < 0 ? "即将触发" : `还有 ${fmtDuration(left)}`,
            }),
          ]),
          el("td", { text: fmtTime(timer.lastMs) }),
          el("td", { class: "muted", text: passed === null ? "—" : `${fmtDuration(passed)}前` }),
          el("td", {}, [
            el("button", {
              class: "linkish",
              text: timer.unit,
              onclick: () => showSubtab("units", { unit: timer.unit, scope: timer.scope }),
            }),
          ]),
          el("td", {}, [
            timer.activates
              ? el("span", { class: "muted", text: timer.activates })
              : el("span", { class: "muted", text: "—" }),
          ]),
        ]),
      );
    }
    tableHost.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [
          el("tr", {}, ["下次触发", "剩余", "上次触发", "距今", "定时器", "触发的单元"].map((h) => el("th", { text: h }))),
        ]),
        tbody,
      ]),
    );
  }

  scopeSel.addEventListener("change", () => draw().catch(() => {}));
  clear(host);
  host.append(
    el("div", { class: "toolbar" }, [scopeSel, summary]),
    tableHost,
    el("p", {
      class: "muted",
      text: "「剩余 / 距今」由浏览器用绝对时间现算（systemctl 的 JSON 输出里 `left` 与 `next` 是同一个时间戳，不可用）。",
    }),
  );
  await draw();
}

// ---------------------------------------------------------------------------
// 子页：启动耗时
// ---------------------------------------------------------------------------

async function viewBoot(host, _arg) {
  const data = await api("/api/services/boot");
  clear(host);

  if (data.error) {
    host.append(el("p", { class: "alert warn", text: data.error }));
  }

  const maxMs = data.blame.length ? data.blame[0].ms : 1;

  host.append(
    cards([
      { label: "总计", value: data.totalMs === null ? "—" : fmtDuration(data.totalMs), hint: "从固件到默认目标" },
      ...data.phases.map((phase) => ({ label: phase.name, value: fmtDuration(phase.ms) })),
      { label: "抵达目标", value: data.targetMs === null ? "—" : fmtDuration(data.targetMs), hint: "userspace 内" },
    ]),
    el("p", { class: "muted mono", text: data.summary || "（无输出）" }),
    el("h3", { text: "耗时排行（systemd-analyze blame）" }),
  );

  if (!data.blame.length) {
    host.append(el("p", { class: "muted", text: "没有可用的 blame 数据。" }));
    return;
  }

  const tbody = el("tbody");
  for (const entry of data.blame) {
    tbody.append(
      el("tr", {}, [
        el("td", { class: "muted", text: fmtDuration(entry.ms) }),
        el("td", {}, [el("div", { class: "blame-bar", style: `width:${Math.max(2, Math.round((entry.ms / maxMs) * 100))}%` })]),
        el("td", {}, [el("span", { class: "mono", text: entry.unit })]),
      ]),
    );
  }
  host.append(
    el("div", { class: "table-host" }, [
      el("table", { class: "grid" }, [
        el("thead", {}, [el("tr", {}, ["耗时", "占比", "单元"].map((h) => el("th", { text: h })))]),
        tbody,
      ]),
    ]),
  );
}

// ---------------------------------------------------------------------------
// 子页：日志
// ---------------------------------------------------------------------------

async function viewLogs(host, arg) {
  // 直接进入本页时也可能需要单元名候选
  if (!cache.units.length) {
    const data = await api("/api/services/units?scope=all");
    cache.units = data.items;
    cache.agent = data.agent;
  }

  const scopeSel = select([["system", "系统"], ["user", "用户"]], arg?.scope ?? "system");
  const unitInput = el("input", {
    class: "filter mono",
    type: "search",
    list: "svc-unit-candidates",
    placeholder: "单元名（留空 = 该范围全部日志）",
  });
  const datalist = el("datalist", { id: "svc-unit-candidates" });
  const linesSel = select([["50", "50 行"], ["200", "200 行"], ["1000", "1000 行"], ["5000", "5000 行"]], "200");
  const view = el("button", { class: "btn primary", text: "查看" });
  const out = el("pre", { class: "logview" });
  const info = el("p", { class: "muted" });

  function fillCandidates() {
    clear(datalist);
    for (const unit of cache.units.filter((u) => u.scope === scopeSel.value)) {
      datalist.append(el("option", { value: unit.unit }));
    }
  }

  async function load() {
    info.textContent = "加载中…";
    out.textContent = "";
    const params = new URLSearchParams({
      scope: scopeSel.value,
      lines: linesSel.value,
    });
    if (unitInput.value.trim()) params.set("unit", unitInput.value.trim());
    try {
      const data = await api(`/api/services/logs?${params}`);
      info.textContent = `journalctl ${data.unit ? `${data.unit} · ` : ""}最近 ${data.lines} 行（${scopeLabel(data.scope)}范围）`;
      out.textContent = data.text || "（没有日志）";
      if (data.error) out.textContent = `读取失败：${data.error}`;
    } catch (error) {
      info.textContent = "";
      out.textContent = `读取失败：${error?.message || error}`;
    }
  }

  view.addEventListener("click", () => load().catch(() => {}));
  unitInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") load().catch(() => {});
  });
  scopeSel.addEventListener("change", () => {
    fillCandidates();
    unitInput.value = "";
  });

  if (arg?.unit) unitInput.value = arg.unit;
  fillCandidates();

  clear(host);
  host.append(
    el("div", { class: "toolbar" }, [scopeSel, unitInput, linesSel, view, datalist]),
    info,
    out,
  );
  await load();
}
