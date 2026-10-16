// 核心视图：概览。展示主机信息 + 各模块贡献的摘要卡片。
import { api, el, clear, cards, bytesToHuman } from "/lib.js";

export async function render(panel) {
  const [host, overview] = await Promise.all([api("/api/host"), api("/api/overview")]);
  const used = host.disk.usedPercent;
  const warn = used >= 85;

  clear(panel);
  panel.append(
    el("h2", { text: "主机" }),
    cards([
      { label: "主机名", value: host.hostname },
      { label: "内核", value: host.kernel },
      {
        label: "CPU",
        value: `${host.cpus} 核`,
        hint: `负载 ${host.loadAvg.map((n) => n.toFixed(2)).join(" / ")}`,
      },
      {
        label: "内存",
        value: `${bytesToHuman(host.mem.used)} / ${bytesToHuman(host.mem.total)}`,
      },
      {
        label: "根分区",
        value: `${used.toFixed(1)}%`,
        hint: `${bytesToHuman(host.disk.usedBytes)} / ${bytesToHuman(host.disk.totalBytes)}`,
      },
    ]),
    el("h2", { text: "来自各模块" }),
    overview.modules.length
      ? cards(overview.modules)
      : el("p", { class: "muted", text: "暂无模块摘要。" }),
    el("div", { class: warn ? "alert warn" : "alert" }, [
      el("strong", { text: warn ? "⚠ 磁盘偏紧：" : "磁盘：" }),
      el("span", {
        text: `根分区已用 ${used.toFixed(1)}%，可用 ${bytesToHuman(host.disk.freeBytes)}。`,
      }),
    ]),
    el("p", { class: "muted", text: `${host.distro.pretty} · 运行时长 ${formatUptime(host.uptimeSec)}` }),
  );
}

function formatUptime(seconds) {
  const s = Math.floor(seconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  return days > 0 ? `${days} 天 ${hours} 小时` : `${hours} 小时 ${mins} 分`;
}
