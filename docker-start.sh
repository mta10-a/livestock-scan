#!/bin/sh
set -u

PORT=5000 python3 /app/ai-service/app.py &
AI_PID=$!

i=0
while [ "$i" -lt 90 ]; do
  if ! kill -0 "$AI_PID" 2>/dev/null; then
    echo "Layanan AI gagal dimulai." >&2
    exit 1
  fi
  if python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5000/health', timeout=2)" 2>/dev/null; then
    break
  fi
  i=$((i + 1))
  sleep 1
done

cd /app/backend
node server.js &
BACKEND_PID=$!

bersihkan() {
  kill "$AI_PID" "$BACKEND_PID" 2>/dev/null || true
}

trap bersihkan INT TERM

while kill -0 "$AI_PID" 2>/dev/null && kill -0 "$BACKEND_PID" 2>/dev/null; do
  sleep 2
done

bersihkan
wait "$AI_PID" 2>/dev/null || true
wait "$BACKEND_PID" 2>/dev/null || true
exit 1
