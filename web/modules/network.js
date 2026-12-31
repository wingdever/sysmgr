// network 模块视图：监听暴露面、放行登记、防火墙、nginx/TLS（服务器安全事实）。
import { api, apiSend, el, clear, cards, table, setStatus, bytesToHuman } from "/lib.js";

export async function render(panel) {
  clear(panel);
  const host = el("div", { class: "net-view" });
  panel.append(host);
  setStatus("加载中…");
  try {
    await draw(host);
    setStatus("就绪");
  } catch (error) {
    clear(host);
    host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
    setStatus("出错", true);
  }
}

async function draw(host) {
  const [listeners, allow, firewall, nginx] = await Promise.all([
    api("/api/network/listeners"),
    api("/api/network/allowlist"),
    api("/api/network/firewall"),
    api("/api/network/nginx"),
  ]);
  clear(host);

  host.append(
    cards([
      { label: "监听条目", value: listeners.total },
      { label: "公网监听", value: listeners.exposed, hint: "非回环绑定" },
      { label: "未放行公网监听", value: listeners.unlisted.length },
      { label: "放行登记", value: allow.total },
    ]),
  );

  // 监听与暴露面
  host.append(el("h2", { text: "监听与暴露面" }));
  const listenerRows = listeners.entries.map((entry) => {
    const procs = entry.processes.map((p) => `${p.name}(${p.pid})`).join(", ");
    return [
      entry.protocol,
      entry.address,
      entry.port,
      entry.scope,
      entry.exposed ? (entry.allowlisted ? "已放行" : "未放行") : "回环",
      procs || "-",
    ];
  });
  host.append(
    listeners.entries.length
      ? table(["协议", "地址", "端口", "范围", "放行", "进程"], listenerRows)
      : el("p", { class: "alert", text: "没有监听条目。" }),
  );

  // 放行登记
  host.append(el("h2", { text: "放行登记（用户知识）" }));
  host.append(
    el("p", {
      class: "muted",
      text: "哪些公网监听 / 登录方式 / 管理来源是有意允许的。listener 的 target 形如 tcp/8443。",
    }),
  );
  if (allow.items.length) {
    host.append(
      table(
        ["类型", "目标", "用途", ""],
        allow.items.map((item) => [item.kind, item.target, item.purpose || "-", "删除"]),
      ),
    );
    // 给最后一列绑定删除
    const rows = host.querySelectorAll("table.grid:last-of-type tbody tr");
    rows.forEach((tr, idx) => {
      const item = allow.items[idx];
      const cell = tr.lastElementChild;
      if (!item || !cell) return;
      cell.replaceChildren(
        el("button", {
          class: "btn",
          text: "删除",
          onclick: async () => {
            await apiSend(`/api/network/allowlist/${item.id}`, "DELETE");
            await draw(host);
          },
        }),
      );
    });
  } else {
    host.append(el("p", { class: "muted", text: "暂无放行登记。" }));
  }

  const kindSel = el("select", {}, [
    el("option", { value: "listener", text: "listener（公网监听）" }),
    el("option", { value: "login", text: "login（登录方式）" }),
    el("option", { value: "admin_source", text: "admin_source（管理来源）" }),
  ]);
  const targetInput = el("input", { type: "text", placeholder: "tcp/8443 或 113.73.171.14" });
  const purposeInput = el("input", { type: "text", placeholder: "用途说明" });
  const addBtn = el("button", {
    class: "btn",
    text: "添加放行",
    onclick: async () => {
      try {
        await apiSend("/api/network/allowlist", "POST", {
          kind: kindSel.value,
          target: targetInput.value.trim(),
          purpose: purposeInput.value.trim(),
        });
        targetInput.value = "";
        purposeInput.value = "";
        await draw(host);
      } catch (error) {
        setStatus(`添加失败：${error.message}`, true);
      }
    },
  });
  host.append(el("div", { class: "toolbar" }, [kindSel, targetInput, purposeInput, addBtn]));

  // 防火墙
  host.append(el("h2", { text: "防火墙" }));
  const ufw = firewall.ufw;
  host.append(
    el("p", {
      class: "muted",
      text: `ufw：${ufw.status}${ufw.logging ? ` · logging ${ufw.logging}` : ""}${
        ufw.defaults ? ` · 默认 ${ufw.defaults}` : ""
      }${ufw.source !== "helper" ? `（来源：${ufw.source}）` : ""}`,
    }),
  );
  if (ufw.note) host.append(el("p", { class: "muted", text: ufw.note }));
  host.append(
    ufw.rules.length
      ? el("pre", { class: "mono", text: ufw.rules.join("\n") })
      : el("p", { class: "muted", text: "没有可展示的 ufw 规则。" }),
  );
  host.append(el("h3", { text: "nft 规则集" }));
  if (firewall.nft.available && firewall.nft.text) {
    host.append(el("pre", { class: "mono", text: firewall.nft.text }));
  } else {
    host.append(el("p", { class: "muted", text: firewall.nft.note || "不可用" }));
  }

  // nginx / TLS
  host.append(el("h2", { text: "nginx 与 TLS" }));
  if (nginx.sites.length) {
    host.append(
      table(
        ["配置文件", "listen", "server_name", "proxy_pass", "证书"],
        nginx.sites.map((site) => [
          site.file,
          site.listen.join(", ") || "-",
          site.serverName.join(", ") || "-",
          site.proxyPass.join(", ") || "-",
          site.sslCertificates.join(", ") || "-",
        ]),
      ),
    );
  } else {
    host.append(el("p", { class: "muted", text: "没有可读的 nginx 站点配置。" }));
  }
  if (nginx.certs.length) {
    host.append(
      table(
        ["证书", "到期时间", "剩余天数"],
        nginx.certs.map((cert) => [
          cert.path,
          cert.notAfter ?? cert.error ?? "-",
          cert.daysLeft ?? "-",
        ]),
      ),
    );
  }
  for (const note of nginx.notes) host.append(el("p", { class: "muted", text: note }));

  // 网络流量（每 3 秒刷新）
  host.append(el("h2", { text: "网络流量" }));
  const trafficBox = el("div", { class: "net-traffic" });
  host.append(trafficBox);
  startTrafficPolling(host);
}

let trafficTimer = 0;

function rateText(bps) {
  return `${bytesToHuman((Number(bps) || 0) / 8)}/s`;
}

async function drawTraffic(box) {
  const data = await api("/api/network/traffic");
  clear(box);
  const ifaceRows = data.interfaces.map((item) => [
    item.name,
    item.operstate,
    rateText(item.rxRateBps),
    rateText(item.txRateBps),
    bytesToHuman(item.rxBytes),
    bytesToHuman(item.txBytes),
  ]);
  box.append(el("h3", { text: "网卡速率" }));
  box.append(table(["网卡", "状态", "接收速率", "发送速率", "累计接收", "累计发送"], ifaceRows));
  const connRows = data.connections.slice(0, 15).map((c) => [
    c.protocol,
    c.state,
    c.local,
    c.peer,
    c.process ? `${c.process}(${c.pid ?? "?"})` : "-",
    c.rxBytes == null ? "-" : bytesToHuman(c.rxBytes),
    c.txBytes == null ? "-" : bytesToHuman(c.txBytes),
  ]);
  box.append(el("h3", { text: "连接流量（Top，TCP 字节）" }));
  box.append(
    connRows.length
      ? table(["协议", "状态", "本地", "对端", "进程", "接收", "发送"], connRows)
      : el("p", { class: "muted", text: "没有连接信息。" }),
  );
  const notes = [...(data.notes || [])];
  notes.push(`采样间隔：${data.intervalMs ? `${(data.intervalMs / 1000).toFixed(1)} 秒` : "首次"}`);
  box.append(el("p", { class: "muted", text: notes.join(" · ") }));
}

function startTrafficPolling(host) {
  if (trafficTimer) clearInterval(trafficTimer);
  const tick = async () => {
    const box = host.querySelector(".net-traffic");
    if (!box || !host.isConnected) {
      if (trafficTimer) clearInterval(trafficTimer);
      trafficTimer = 0;
      return;
    }
    try {
      await drawTraffic(box);
    } catch (error) {
      clear(box);
      box.append(el("p", { class: "muted", text: `流量获取失败：${error?.message || error}` }));
    }
  };
  // 延后到本轮同步渲染结束（应用外壳完成页面替换）后再取第一次数据
  setTimeout(tick, 0);
  trafficTimer = setInterval(tick, 3000);
}
