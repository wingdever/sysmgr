#!/usr/bin/env bash
# 安装 sysmgr 特权助手（root）—— 整个项目里唯一以特权运行的组件。
#
#   sudo bash deploy/install-agent.sh
#
# 它做三件事：
#   1. 由 .in 模板生成两个 systemd **系统级** 单元（路径与属主按当前环境替换）；
#   2. 启用 sysmgr-agent.socket（socket 激活：平时没有常驻进程）；
#   3. 打印结果与卸载方法。
#
# 卸载：
#   sudo systemctl disable --now sysmgr-agent.socket
#   sudo rm -f /etc/systemd/system/sysmgr-agent.{socket,service}
#   sudo systemctl daemon-reload
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
project_root=$(dirname "$here")
dest=/etc/systemd/system

if [[ $EUID -ne 0 ]]; then
  echo "必须以 root 运行：sudo bash $0" >&2
  exit 1
fi

node_bin=$(command -v node || true)
if [[ -z $node_bin ]]; then
  echo "找不到 node 可执行文件" >&2
  exit 1
fi

if [[ ! -f $project_root/src/helper/agent.ts ]]; then
  echo "项目路径看起来不对：$project_root" >&2
  exit 1
fi

# socket 的属主 = 真正的人类用户（即 web 服务运行者）
owner=${SUDO_USER:-$(id -un)}
owner_home=$(getent passwd "$owner" | cut -d: -f6)
if [[ -z $owner_home ]]; then
  echo "无法确定用户 $owner 的家目录" >&2
  exit 1
fi
# approval 级动作是否强制设备批准签名（服务器部署请设 1）
approval_enforce=${SYSMGR_APPROVAL_ENFORCE:-0}

render() { # $1=模板 $2=输出
  sed -e "s|@PROJECT_ROOT@|$project_root|g" \
      -e "s|@NODE@|$node_bin|g" \
      -e "s|@OWNER@|$owner|g" \
      -e "s|@OWNER_HOME@|$owner_home|g" \
      -e "s|@APPROVAL_ENFORCE@|$approval_enforce|g" \
      "$1" >"$2"
  chmod 0644 "$2"
}

echo "项目根目录 : $project_root"
echo "node       : $node_bin"
echo "socket 属主: $owner ($owner_home)"
echo "批准校验   : SYSMGR_APPROVAL_ENFORCE=$approval_enforce"
echo

render "$here/sysmgr-agent.socket.in" "$dest/sysmgr-agent.socket"
render "$here/sysmgr-agent.service.in" "$dest/sysmgr-agent.service"

systemctl daemon-reload
systemctl enable --now sysmgr-agent.socket

echo
systemctl status --no-pager --lines=0 sysmgr-agent.socket || true
echo
echo "✔ 特权助手已安装。sysmgr 现在可以执行系统级写操作（如 systemctl restart）。"
echo
echo "查看日志：journalctl -u sysmgr-agent -f"
echo "卸载    ：sudo systemctl disable --now sysmgr-agent.socket"
echo "          sudo rm -f $dest/sysmgr-agent.{socket,service} && sudo systemctl daemon-reload"
