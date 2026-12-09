#!/usr/bin/env bash
# Linux counterpart of start-sac-web.bat: run the workbench web host and the
# admin console, restarting both if the launcher exits on its own.
# AI Shell must be installed with the official install.sh (~/.aishell-app),
# or SAC_AI_SHELL_INSTALL must point at an unpacked linux-unpacked directory.
# Ctrl+C / SIGTERM / SIGHUP stop the launcher (which stops its children) and end the loop.
set -u
cd "$(dirname -- "$(readlink -f -- "$0")")/dsh-plugin" || exit 1

child=
stop() {
  trap - INT TERM HUP
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null
    wait "$child"
  fi
  exit 0
}
trap stop INT TERM HUP

while true; do
  node start-web.js "$@" &
  child=$!
  wait "$child"
  child=
  echo
  echo "AI Shell 工作台已退出，3 秒后自动重启用户端和运营端..."
  sleep 3
done
