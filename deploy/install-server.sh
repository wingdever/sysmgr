#!/usr/bin/env bash
# 在服务器上安装 sysmgr（用户级 Web 服务 + root 特权助手，启用设备批准校验）。
#
#   cd /home/agent/Projects/sysmgr
#   sudo SUDO_USER=agent bash deploy/install-server.sh
#
# 前置：目标用户有 Node >= 22.6（原生执行 TS）、已启用 linger，且仓库放在
# 目标用户家目录的 Projects/sysmgr（或已由 SYSMGR_PROJECT_ROOT 指定）。
# 本脚本幂等，可重复执行（升级后重跑即重装单元并重启）。
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "必须以 root 运行：sudo SUDO_USER=<owner> bash $0" >&2
  exit 1
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
project_root=${SYSMGR_PROJECT_ROOT:-$(dirname "$here")}
owner=${SUDO_USER:-$(stat -c %U "$project_root")}
owner_home=$(getent passwd "$owner" | cut -d: -f6)
if [[ -z $owner_home ]]; then
  echo "无法确定用户 $owner 的家目录" >&2
  exit 1
fi
owner_uid=$(id -u "$owner")
export XDG_RUNTIME_DIR=/run/user/$owner_uid
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$owner_uid/bus

if [[ ! -f $project_root/src/index.ts ]]; then
  echo "项目路径看起来不对：$project_root" >&2
  exit 1
fi

echo "项目根目录 : $project_root"
echo "运行用户   : $owner ($owner_home)"

# 1) 特权助手（root；SYSMGR_APPROVAL_ENFORCE=1 强制 approval 级动作验签）
SUDO_USER="$owner" SYSMGR_APPROVAL_ENFORCE=1 bash "$project_root/deploy/install-agent.sh" >/dev/null
systemctl restart sysmgr-agent.socket
echo "✔ 特权助手已安装并启用批准校验（sysmgr-agent.socket）"

# 2) 用户级 sysmgr 服务（只监听 127.0.0.1:5180）
install -d -o "$owner" -g "$owner" "$owner_home/.config/systemd/user"
install -o "$owner" -g "$owner" -m 0644 \
  "$project_root/deploy/sysmgr.service" \
  "$owner_home/.config/systemd/user/sysmgr.service"
runuser -u "$owner" -- env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  systemctl --user daemon-reload
runuser -u "$owner" -- env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  systemctl --user enable sysmgr.service
runuser -u "$owner" -- env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  systemctl --user restart sysmgr.service
sleep 1
runuser -u "$owner" -- env XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  systemctl --user is-active sysmgr.service
echo "✔ sysmgr 用户服务已启用：http://127.0.0.1:5180"

# 3) 自检
health=$(curl -fsS http://127.0.0.1:5180/api/health || true)
if [[ -z $health ]]; then
  echo "sysmgr 健康检查失败，请查看 journalctl --user -u sysmgr" >&2
  exit 1
fi
echo "✔ 健康检查：$health"
echo
echo "下一步：给该用户的设备授权表放入已配对设备公钥（agent 的 user/remote/authorized_keys），"
echo "然后可用：node $project_root/src/cli.ts facts security|network / candidates / proposals ..."
