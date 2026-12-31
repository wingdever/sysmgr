// proposals 模块视图：高危动作提议列表、详情、意见与签名决定。
import { api, apiSend, el, clear, cards, setStatus } from "/lib.js";

export async function render(panel) {
  clear(panel);
  const host = el("div", { class: "proposals-view" });
  panel.append(host);
  await showList(host);
}

async function showList(host) {
  setStatus("加载中…");
  try {
    const [{ items, total }, actions] = await Promise.all([
      api("/api/proposals?limit=100"),
      api("/api/proposals/actions"),
    ]);
    clear(host);
    setStatus("就绪");
    const counts = {};
    for (const p of items) counts[p.status] = (counts[p.status] ?? 0) + 1;
    host.append(
      cards([
        { label: "提议总数", value: total },
        { label: "待议", value: counts.pending ?? 0 },
        { label: "已批准/执行", value: (counts.approved ?? 0) + (counts.executed ?? 0) },
        { label: "失败", value: counts.failed ?? 0 },
      ]),
    );
    host.append(el("p", { class: "muted", text: "提交提议请用 sysmgr-ctl 或 POST /api/proposals；这里查看、讨论与粘贴签名决定。" }));

    if (items.length === 0) {
      host.append(el("p", { class: "alert", text: "还没有提议。" }));
    } else {
      const rows = items.map((p) => {
        const tr = el("tr", {}, [
          el("td", { text: p.id }),
          el("td", { class: "mono", text: p.action }),
          el("td", { text: p.status }),
          el("td", { text: p.source || "-" }),
          el("td", { text: new Date(p.createdAt).toLocaleString() }),
          el("td", { text: new Date(p.expiresAt).toLocaleString() }),
          el("td", {}, [el("button", { class: "btn", text: "详情", onclick: () => showDetail(host, p.id) })]),
        ]);
        return tr;
      });
      host.append(
        el("table", { class: "grid" }, [
          el("thead", {}, [el("tr", {}, ["#", "动作", "状态", "来源", "创建", "过期", ""].map((h) => el("th", { text: h })))]),
          el("tbody", {}, rows),
        ]),
      );
    }

    // 动作分级表
    host.append(el("h2", { text: "动作清单与风险分级" }));
    host.append(
      el("table", { class: "grid" }, [
        el("thead", {}, [el("tr", {}, ["动作", "分级", "参数", "说明"].map((h) => el("th", { text: h })))]),
        el(
          "tbody",
          {},
          actions.actions.map((a) =>
            el("tr", {}, [
              el("td", { class: "mono", text: a.id }),
              el("td", { text: a.tier === "approval" ? "必须提议（设备签名）" : "自动（低风险）" }),
              el("td", { text: Object.keys(a.args).join(", ") || "-" }),
              el("td", { text: a.description }),
            ]),
          ),
        ),
      ]),
    );
  } catch (error) {
    clear(host);
    host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
    setStatus("出错", true);
  }
}

async function showDetail(host, id) {
  clear(host);
  setStatus("加载中…");
  let detail;
  try {
    detail = await api(`/api/proposals/${id}`);
    setStatus("就绪");
  } catch (error) {
    host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
    setStatus("出错", true);
    return;
  }

  const back = el("button", { class: "btn", text: "← 返回列表", onclick: () => showList(host) });
  const refresh = el("button", { class: "btn", text: "刷新", onclick: () => showDetail(host, id) });
  host.append(el("div", { class: "toolbar" }, [back, refresh]));

  host.append(el("h2", { text: `提议 #${detail.id} · ${detail.action}` }));
  host.append(
    el("table", { class: "grid" }, [
      el("tbody", {}, [
        ["状态", detail.status],
        ["参数", JSON.stringify(detail.args)],
        ["参数哈希", detail.argsHash],
        ["来源", detail.source || "-"],
        ["创建时间", new Date(detail.createdAt).toLocaleString()],
        ["过期时间", new Date(detail.expiresAt).toLocaleString()],
        ["分析建议", detail.analysis || "-"],
        ["回滚方式", detail.rollback || "-"],
        ["引用的 fact", JSON.stringify(detail.facts)],
        ["决定", detail.decisionChoice ? `${detail.decisionChoice} · ${detail.decisionDevice}` : "-"],
        ["执行结果", detail.result ? JSON.stringify(detail.result) : "-"],
      ].map(([k, v]) => el("tr", {}, [el("th", { text: k }), el("td", { text: String(v) })]))),
    ]),
  );

  // 意见
  host.append(el("h2", { text: `意见（${detail.comments.length}）` }));
  for (const c of detail.comments) {
    host.append(
      el("div", { class: "card" }, [
        el("div", { class: "muted", text: `${c.author} · ${new Date(c.createdAt).toLocaleString()}` }),
        el("div", { text: c.body }),
      ]),
    );
  }
  const authorInput = el("input", { type: "text", placeholder: "作者（如 desktop-agent）" });
  const bodyInput = el("textarea", { rows: "3", placeholder: "意见内容（支持 / 反对 / 补充证据 / 风险点）" });
  const postBtn = el("button", {
    class: "btn",
    text: "追加意见",
    onclick: async () => {
      try {
        await apiSend(`/api/proposals/${id}/comments`, "POST", {
          author: authorInput.value.trim(),
          body: bodyInput.value.trim(),
        });
        bodyInput.value = "";
        await showDetail(host, id);
      } catch (error) {
        setStatus(`提交失败：${error.message}`, true);
      }
    },
  });
  host.append(el("div", {}, [authorInput, bodyInput, postBtn]));

  // 决定：粘贴设备签名批准 JSON
  host.append(el("h2", { text: "设备签名决定" }));
  host.append(
    el("p", {
      class: "muted",
      text: "粘贴由手机设备签名得到的批准/拒绝 JSON（proposalId / action / argsHash / choice / expires / device / signature）。",
    }),
  );
  const decideInput = el("textarea", { rows: "5", placeholder: '{"proposalId":1,"action":"...","argsHash":"...","choice":"approve","expires":...,"device":"SHA256:...","signature":"..."}' });
  const decideBtn = el("button", {
    class: "btn",
    text: "提交决定",
    onclick: async () => {
      let approval;
      try {
        approval = JSON.parse(decideInput.value);
      } catch {
        setStatus("批准 JSON 解析失败", true);
        return;
      }
      try {
        await apiSend(`/api/proposals/${id}/decide`, "POST", { approval });
        await showDetail(host, id);
      } catch (error) {
        setStatus(`决定失败：${error.message}`, true);
      }
    },
  });
  host.append(el("div", {}, [decideInput, decideBtn]));
}
