// resources 模块视图：资源热点应用 + 推给 CodeBuddy 编写识别文档与处理建议。
import { api, apiSend, el, clear, cards, table, bytesToHuman, setStatus } from "/lib.js";

function fmtTime(ms) {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

function fmtAge(ms) {
  if (!ms) return "-";
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天${h}时`;
  if (h > 0) return `${h}时${m}分`;
  return `${m}分`;
}

function appRow(a) {
  const kind = a.unit ? `${a.scope === "user" ? "user" : "system"} 单元` : "进程组";
  const meta = a.unitMeta ? `${a.unitMeta.activeState}/${a.unitMeta.unitFileState}` : "-";
  return [
    a.label,
    kind,
    `${a.cpuPercent.toFixed(1)}%`,
    `${bytesToHuman(a.rssBytes)} (${a.memPercent.toFixed(1)}%)`,
    a.processCount,
    fmtAge(a.oldestStartedAt),
    a.ports.join(", ") || "-",
    a.heavyReasons.map((r) => (r === "mem" ? "内存" : "CPU")).join("+") || "-",
    meta,
    a.topProcess ? `${a.topProcess.name}(${a.topProcess.pid}) ${a.topProcess.command.slice(0, 60)}` : "-",
  ];
}

const HEADERS = ["应用", "类型", "CPU", "内存(RSS)", "进程数", "运行时长", "端口", "命中", "单元状态", "代表进程/命令"];

export async function render(panel) {
  setStatus("加载中…");
  await draw(panel);
  setStatus("就绪");
}

async function draw(host) {
  try {
    const [snapshot, audits] = await Promise.all([
      api("/api/resources/heavy"),
      api("/api/resources/audits"),
    ]);
    clear(host);
    host.append(
      cards([
        { label: "热点应用（超阈值）", value: snapshot.heavy.length, hint: `内存 ≥ ${snapshot.thresholds.memMb}MB 或 CPU ≥ ${snapshot.thresholds.cpuPct}%` },
        { label: "聚合应用数（Top 30）", value: snapshot.apps.length },
        { label: "总内存", value: bytesToHuman(snapshot.totalMemBytes) },
        { label: "采样窗口", value: `${snapshot.windowMs} ms` },
      ]),
    );
    host.append(el("div", { class: "toolbar" }, [
      el("button", { class: "btn", text: "刷新", onclick: () => draw(host) }),
    ]));

    host.append(el("h2", { text: `活跃量/资源占用较大的应用（${snapshot.heavy.length}）` }));
    if (snapshot.heavy.length) {
      host.append(table(HEADERS, snapshot.heavy.map(appRow)));
    } else {
      host.append(el("p", { class: "muted", text: "没有超过阈值的应用。" }));
    }

    // 推送给 CodeBuddy
    host.append(el("h2", { text: "推给 CodeBuddy 识别并编写分析文档" }));
    host.append(
      el("p", {
        class: "muted",
        text: "把上面的热点应用快照派工给 CodeBuddy（codebuddy-manager）：识别每个应用是什么、写一份 Markdown 文档并给出处理建议（保留 / 可关闭 / 观察）。不会自动停任何服务。",
      }),
    );
    const noteInput = el("input", { type: "text", placeholder: "补充说明（可选，如：hermes 我不需要）" });
    const pushBtn = el("button", {
      class: "btn primary",
      text: "推送并生成文档",
      onclick: async () => {
        pushBtn.disabled = true;
        try {
          await apiSend("/api/resources/audits", "POST", { note: noteInput.value.trim() });
          noteInput.value = "";
          await draw(host);
        } catch (error) {
          setStatus(`推送失败：${error.message}`, true);
        } finally {
          pushBtn.disabled = false;
        }
      },
    });
    host.append(el("div", { class: "toolbar" }, [noteInput, pushBtn]));

    host.append(el("h2", { text: `审计文档（${audits.items.length}）` }));
    const docBox = el("pre", { class: "mono", style: "white-space:pre-wrap;max-height:520px;overflow:auto" });
    if (audits.items.length === 0) {
      host.append(el("p", { class: "muted", text: "还没有审计记录。" }));
    } else {
      host.append(
        table(
          ["#", "时间", "状态", "说明", "文档", ""],
          audits.items.map((a) => [
            a.id,
            fmtTime(a.createdAt),
            a.status,
            a.note || "-",
            a.docExists ? `${bytesToHuman(a.docSizeBytes)} · ${a.docPath}` : a.docPath,
            "查看",
          ]),
        ),
      );
      const rows = host.querySelectorAll("table.grid:last-of-type tbody tr");
      rows.forEach((tr, idx) => {
        const audit = audits.items[idx];
        if (!audit) return;
        const cell = tr.lastElementChild;
        if (!cell) return;
        const btn = el("button", {
          class: "btn",
          text: "查看",
          onclick: async () => {
            try {
              const data = await api(`/api/resources/audits/${audit.id}`);
              docBox.textContent = typeof data.doc === "string" ? data.doc : "（CodeBuddy 尚未写出文档，稍后刷新再试；状态：" + data.audit.status + "）";
              docBox.scrollIntoView({ block: "nearest" });
            } catch (error) {
              setStatus(`读取文档失败：${error.message}`, true);
            }
          },
        });
        cell.replaceChildren(btn);
      });
    }
    host.append(docBox);
    void apiSend; // 保留引用（部分打包/裁剪场景）
  } catch (error) {
    clear(host);
    host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
    setStatus("出错", true);
  }
}
