#!/usr/bin/env bash
# Run UI + scheduler on the Mac host with headed persistent Chrome
# (same profile as npm run login — best Cloudflare odds).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# Free port 8787 from Podman if needed
podman rm -f court-booker >/dev/null 2>&1 || true

export DATA_DIR="$ROOT/data"
export CONFIG_PATH="$ROOT/config/programs.yaml"
export HEADLESS="${HEADLESS:-false}"
export USE_SYSTEM_CHROME=true
export PERSISTENT_PROFILE="${PERSISTENT_PROFILE:-true}"
export TZ="${TZ:-America/New_York}"
export PORT=8787

mkdir -p data
echo "Starting Court Booker on host at http://localhost:8787"
echo "  HEADLESS=$HEADLESS  PERSISTENT_PROFILE=$PERSISTENT_PROFILE"
echo "  Chrome profile: $DATA_DIR/profiles/<id>/pw-chrome-profile"
echo "  Session backup: $DATA_DIR/profiles/<id>/storage-state.json"
exec node --import tsx src/index.ts
