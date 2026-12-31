// security 模块视图：sshd 配置、凭据权限、登录摘要、更新、失败单元、敏感变更。
import { api, el, clear, cards, table, setStatus } from "/lib.js";

const SSHD_KEYS = [
  "permitrootlogin",
  "passwordauthentication",
  "pubkeyauthentication",
  "permitemptypasswords",
  "port",
  "allowusers",
  "maxauthtries",
  "x11forwarding",
];

export async function render(panel) {
  clear(panel);
  const host = el("div", { class: "sec-view" });
  panel.append(host);
  setStatus("加载中…");
  try {
    const data = await api("/api/security/facts");
    draw(host, data);
    setStatus("就绪");
  } catch (error) {
    clear(host);
    host.append(el("p", { class: "alert warn", text: `加载失败：${error?.message || error}` }));
    setStatus("出错", true);
  }
}

const credState = (item) => {
  if (!item.exists) return item.note?.startsWith("无法检查") ? "无法检查" : "不存在";
  return item.ok ? "正常" : "权限过宽";
};

function draw(host, data) {
  const { sshd, credentials, logins, updates, services, sensitive } = data;
  clear(host);

  host.append(
    cards([
      { label: "凭据权限异常", value: credentials.issues },
      { label: "安全更新", value: updates.available ? updates.security : "-", hint: updates.available ? `共 ${updates.total} 个待更新` : "无 apt" },
      { label: "失败单元", value: services.systemFailed.length + services.userFailed.length },
      { label: "SSH 失败登录", value: logins.failures.total },
    ]),
  );

  // sshd
  host.append(el("h2", { text: "sshd 生效配置" }));
  if (sshd.note) host.append(el("p", { class: "muted", text: sshd.note }));
  const rows = SSHD_KEYS.filter((k) => k in sshd.config).map((k) => [k, sshd.config[k]]);
  host.append(rows.length ? table(["配置项", "值"], rows) : el("p", { class: "muted", text: "没有可展示的配置项。" }));

  // 凭据权限
  host.append(el("h2", { text: "凭据与密钥权限" }));
  if (credentials.items.length) {
    host.append(
      table(
        ["用途", "路径", "类型", "权限", "期望", "属主", "状态"],
        credentials.items.map((item) => [
          item.label,
          item.path,
          item.kind === "dir" ? "目录" : "文件",
          item.mode ?? "-",
          item.expectedMode,
          item.owner ?? "-",
          credState(item),
        ]),
      ),
    );
  }
  if (credentials.unitsWithPlainEnv.length) {
    host.append(el("h3", { text: "systemd user unit 含明文密钥类环境变量" }));
    host.append(
      table(
        ["unit 文件", "变量名"],
        credentials.unitsWithPlainEnv.map((unit) => [unit.file, unit.keys.join(", ")]),
      ),
    );
  }
  for (const note of credentials.notes) host.append(el("p", { class: "muted", text: note }));

  // 登录
  host.append(el("h2", { text: "SSH 登录摘要" }));
  if (logins.note) host.append(el("p", { class: "muted", text: logins.note }));
  if (logins.failures.byIp.length) {
    host.append(el("h3", { text: "失败登录来源（Top）" }));
    host.append(table(["IP", "次数"], logins.failures.byIp.map((x) => [x.ip, x.count])));
  }
  if (logins.accepted.length) {
    host.append(el("h3", { text: "成功的 SSH 登录" }));
    host.append(
      table(
        ["时间", "方式", "用户", "IP"],
        logins.accepted.map((x) => [x.time, x.method, x.user, x.ip]),
      ),
    );
  }
  if (logins.last.length) {
    host.append(el("h3", { text: "最近登录（last）" }));
    host.append(el("pre", { class: "mono", text: logins.last.join("\n") }));
  }

  // 更新
  host.append(el("h2", { text: "待安装更新" }));
  if (!updates.available) {
    host.append(el("p", { class: "muted", text: updates.reason || "不可用" }));
  } else {
    host.append(
      el("p", { class: "muted", text: `来源：${updates.source} · 共 ${updates.total} 个，其中安全更新 ${updates.security} 个` }),
    );
    if (updates.updates.length) {
      host.append(
        table(
          ["包名", "当前", "可升级到", "安全更新"],
          updates.updates.map((u) => [u.name, u.current, u.next, u.security ? "是" : "-"]),
        ),
      );
    }
  }

  // 失败单元
  host.append(el("h2", { text: "失败的 systemd 单元" }));
  const failedRows = [
    ...services.systemFailed.map((u) => ["系统", u.unit, u.active, u.sub, u.description]),
    ...services.userFailed.map((u) => ["用户", u.unit, u.active, u.sub, u.description]),
  ];
  host.append(
    failedRows.length
      ? table(["范围", "单元", "active", "sub", "描述"], failedRows)
      : el("p", { class: "alert", text: "没有失败的单元。" }),
  );

  // 敏感文件与近期变更
  host.append(el("h2", { text: "敏感文件名扫描" }));
  host.append(
    sensitive.sensitiveFiles.length
      ? table(
          ["路径", "修改时间", "权限"],
          sensitive.sensitiveFiles.map((f) => [f.path, f.mtime, f.mode ?? "-"]),
        )
      : el("p", { class: "muted", text: "没有命中。" }),
  );
  host.append(el("h2", { text: "近 7 天变更（配置目录）" }));
  host.append(
    sensitive.recentChanges.length
      ? table(
          ["路径", "修改时间", "区域"],
          sensitive.recentChanges.slice(0, 100).map((f) => [f.path, f.mtime, f.area]),
        )
      : el("p", { class: "muted", text: "没有近期变更。" }),
  );
  for (const note of sensitive.notes) host.append(el("p", { class: "muted", text: note }));
}
