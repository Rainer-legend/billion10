#!/usr/bin/env bash
set -u

PORT="7101"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_FILE="$ROOT/logs/dev-server.pid"

stop_pid() {
  local pid="$1"
  local i
  kill -TERM "$pid" 2>/dev/null || true
  for i in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.25
  done
  kill -KILL "$pid" 2>/dev/null || true
}

found=0

# 先停监听端口的 node 进程（server/index.mjs 会优雅关闭 Vite 与数据库）
for pid in $(lsof -ti tcp:"$PORT" -sTCP:LISTEN 2>/dev/null || true); do
  found=1
  echo "停止监听端口 ${PORT} 的进程 (PID $pid)…"
  stop_pid "$pid"
done

# 再清理 npm 父进程
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    found=1
    echo "停止 npm 进程 (PID $PID)…"
    stop_pid "$PID"
  fi
  rm -f "$PID_FILE"
fi

if [ "$found" -eq 0 ]; then
  echo "服务未在运行。"
else
  echo "服务已停止。"
fi
