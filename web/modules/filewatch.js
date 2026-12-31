// filewatch 模块视图：监控目录管理、扫描状态与文件变更时间线。
import { api, apiSend, el, clear, cards, table, setStatus } from "/lib.js";

export async function render(panel) {
  clear(panel);
  const host = el("div", { class: "fw-view" });
  panel.append(host);
  await draw(host);
}

function fmtTime(ms) {
  if (!ms) return "-";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

async function draw(host) {
  setStatus("加载中…");
  try {
    const [roots, status, changes] = await Promise.all([
      api("/api/filewatch/roots"),
      api("/api/filewatch/status"),
      api("/api/filewatch/changes?hours=24&limit=200"),
    ]);
    clear(host);
    setStatus("就绪");
    const statusByRoot = new Map(status.items.map((item) => [item.root.id, item.lastScan]));
    host.append(
      cards([
        { label: "监控根目录", value: roots.items.length },
        { label: "近 24h 变更", value: changes.items.length, hint: "元数据/哈希差分" },
      ]),
    );

    host.append(el("h2", { text: "监控根目录" }));
    const scanBtn = el("button", {
      class: "btn",
      text: "立即扫描",
      onclick: async () => {
        try {
          await apiSend("/api/filewatch/scan", "POST", {});
          await draw(host);
        } catch (error) {
          setStatus(`扫描失败：${error.message}`, true);
        }
      },
    });
    host.append(el("div", { class: "toolbar" }, [scanBtn]));

    if (roots.items.length) {
      const rows = roots.items.map((root) => {
        const last = statusByRoot.get(root.id);
        const state = last
          ? `${fmtTime(last.finishedAt)} · ${last.entries} 项${last.baseline ? "（基线）" : ` · 变更 ${last.changes}`}${last.note ? ` · ${last.note}` : ""}`
          : "尚未扫描";
        return [root.id, root.path, root.note || "-", state];
      });
      host.append(table(["ID", "路径", "备注", "最近扫描"], rows));
    } else {
      host.append(el("p", { class: "muted", text: "暂无监控根目录。" }));
    }

    const pathInput = el("input", { type: "text", placeholder: "/absolute/path" });
    const noteInput = el("input", { type: "text", placeholder: "备注（可选）" });
    const addBtn = el("button", {
      class: "btn",
      text: "添加根目录",
      onclick: async () => {
        try {
          await apiSend("/api/filewatch/roots", "POST", { path: pathInput.value, note: noteInput.value });
          pathInput.value = "";
          noteInput.value = "";
          await draw(host);
        } catch (error) {
          setStatus(`添加失败：${error.message}`, true);
        }
      },
    });
    host.append(el("div", { class: "toolbar" }, [pathInput, noteInput, addBtn]));

    host.append(el("h2", { text: "近 24h 变更" }));
    if (changes.items.length === 0) {
      host.append(el("p", { class: "alert", text: "近 24 小时没有检测到文件变更。" }));
    } else {
      host.append(
        table(
          ["时间", "变化", "路径", "变更字段", "根目录"],
          changes.items.map((c) => [
            fmtTime(c.detectedAt),
            c.change,
            c.path,
            (c.detail.fields || []).join(", ") || "-",
            c.rootPath || "-",
          ]),
        ),
      );
    }
  } catch (error) {
    clear(host);
    host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
    setStatus("出错", true);
  }
}
