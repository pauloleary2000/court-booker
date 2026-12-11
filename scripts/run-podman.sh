#!/usr/bin/env bash
# Prefer Podman: ensure host proxy is up, stop Mac host booker, start container.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

mkdir -p data

# Stop host Node booker if it holds :8787
pkill -f "src/index.ts" 2>/dev/null || true
pkill -f "run-host-launchd.sh" 2>/dev/null || true
launchctl bootout "gui/$(id -u)/com.courtbooker.host" 2>/dev/null || true

# Start host CONNECT proxy if needed
if ! curl -sS -o /dev/null --connect-timeout 1 http://127.0.0.1:8888/ 2>/dev/null; then
  echo "Starting host proxy on :8888…"
  nohup node "$ROOT/scripts/host-proxy.mjs" >> "$ROOT/data/host-proxy.log" 2>&1 &
  sleep 1
fi

# Probe proxy accepts TCP
if ! nc -z 127.0.0.1 8888 2>/dev/null; then
  echo "Host proxy not listening on :8888"
  echo "Run: ./scripts/install-host-proxy-launchagent.sh"
  exit 1
fi

# Verify proxy can tunnel HTTPS from the Mac (not just accept TCP)
if ! curl -sS -o /dev/null -w "" -x http://127.0.0.1:8888 --connect-timeout 15 https://example.com/; then
  echo "Host proxy is up but cannot tunnel HTTPS."
  echo "Restart it from this Terminal (not the agent):"
  echo "  pkill -f host-proxy.mjs; nohup node scripts/host-proxy.mjs >> data/host-proxy.log 2>&1 &"
  echo "Or: ./scripts/install-host-proxy-launchagent.sh"
  exit 1
fi

echo "Building/starting court-booker via Podman…"
podman rm -f court-booker >/dev/null 2>&1 || true
podman build -t court-booker:local -f Containerfile .
# host.containers.internal is provided by Podman on Mac (typically 192.168.127.254)
podman run -d --name court-booker --restart always \
  -p 8787:8787 \
  --env-file .env \
  -e DATA_DIR=/app/data \
  -e CONFIG_PATH=/app/config/programs.yaml \
  -e HEADLESS=true \
  -e TZ=America/New_York \
  -e PORT=8787 \
  -e PROXY_SERVER=http://host.containers.internal:8888 \
  -e USE_SYSTEM_CHROME=false \
  -v "$ROOT/config:/app/config:ro" \
  -v "$ROOT/data:/app/data:Z" \
  court-booker:local

sleep 3
podman ps --filter name=court-booker
curl -sS -o /dev/null -w "UI HTTP %{http_code}\n" http://127.0.0.1:8787/ || true
echo "Podman booker up. Proxy: host.containers.internal:8888"
echo "Open http://127.0.0.1:8787 and click Check login"
