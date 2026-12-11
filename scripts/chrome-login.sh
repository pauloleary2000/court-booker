#!/usr/bin/env bash
# Headed Chrome login (no remote-debugging — avoids Cloudflare "Continue" hang).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p data

# Kill leftover debug-Chrome from the old flow (port 9222)
if curl -fsS "http://127.0.0.1:9222/json/version" >/dev/null 2>&1; then
  echo "Stopping old remote-debugging Chrome on :9222…"
  pkill -f "remote-debugging-port=9222" 2>/dev/null || true
  sleep 1
fi

if [[ ! -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]]; then
  echo "Google Chrome is required at /Applications/Google Chrome.app"
  exit 1
fi

echo "Opening headed Chrome for CourtReserve login…"
echo "Complete Cloudflare + login in that window. This script waits up to 5 minutes."
npm run login

echo
echo "Recreating container to pick up data/storage-state.json…"
podman rm -f court-booker >/dev/null 2>&1 || true
podman run -d --name court-booker --restart always \
  -p 8787:8787 --env-file .env \
  -e DATA_DIR=/app/data -e CONFIG_PATH=/app/config/programs.yaml \
  -e HEADLESS=true -e TZ=America/New_York -e PORT=8787 \
  -v "$ROOT/config:/app/config:ro" -v "$ROOT/data:/app/data:Z" \
  court-booker:local >/dev/null

echo "Done. Open http://localhost:8787 and click Check login."
