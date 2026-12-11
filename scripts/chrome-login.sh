#!/usr/bin/env bash
# Headed Chrome login (no remote-debugging — avoids Cloudflare "Continue" hang).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p data

PROFILE="default"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="${2:-}"
      shift 2
      ;;
    --profile=*)
      PROFILE="${1#*=}"
      shift
      ;;
    *)
      echo "Unknown arg: $1 (use --profile <id>)"
      exit 1
      ;;
  esac
done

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

echo "Opening headed Chrome for CourtReserve login (profile: $PROFILE)…"
echo "Complete Cloudflare + login in that window as that member."
npm run login -- --profile "$PROFILE"

echo
echo "Session saved under data/profiles/$PROFILE/storage-state.json"
echo "Restart host booker if needed, then open http://127.0.0.1:8787 and Check login."
