#!/usr/bin/env bash
set -euo pipefail

HOST="127.0.0.1"
PORT="7101"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="$ROOT/logs"
PID_FILE="$LOG_DIR/dev-server.pid"
LOG_FILE="$LOG_DIR/dev-server.log"
HEALTH_URL="http://${HOST}:${PORT}/api/health"

cd "$ROOT"

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    echo "服务已在运行 (PID $PID)：http://${HOST}:${PORT}/"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 ${PORT} 已被占用："
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
  exit 1
fi

mkdir -p "$LOG_DIR"
nohup npm run dev -- --host "$HOST" --port "$PORT" >"$LOG_FILE" 2>&1 &
PID=$!
echo "$PID" > "$PID_FILE"

for _ in $(seq 1 60); do
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "启动失败，日志如下："
    tail -n 40 "$LOG_FILE" || true
    rm -f "$PID_FILE"
    exit 1
  fi
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    echo "启动成功 (PID $PID)：http://${HOST}:${PORT}/"
    echo "日志：$LOG_FILE"
    exit 0
  fi
  sleep 0.5
done

echo "等待服务就绪超时，请查看日志：$LOG_FILE"
exit 1
