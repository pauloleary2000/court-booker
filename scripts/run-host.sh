#!/usr/bin/env bash
# Run UI + scheduler on the Mac host (same IP as interactive login / cf_clearance).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# Free port 8787 from Podman if needed
podman rm -f court-booker >/dev/null 2>&1 || true

export DATA_DIR="$ROOT/data"
export CONFIG_PATH="$ROOT/config/programs.yaml"
export HEADLESS=true
export USE_SYSTEM_CHROME=true
export TZ="${TZ:-America/New_York}"
export PORT=8787

mkdir -p data
echo "Starting Court Booker on host at http://localhost:8787"
echo "Using saved session: $DATA_DIR/storage-state.json"
exec node --import tsx src/index.ts
