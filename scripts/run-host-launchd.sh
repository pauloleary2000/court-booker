#!/usr/bin/env bash
set -euo pipefail
ROOT="/Users/poleary/work/dev/pickleball/court-booker/court-booker"
cd "$ROOT"
export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
set -a
# shellcheck disable=SC1091
source "$ROOT/.env"
set +a
export DATA_DIR="$ROOT/data"
export CONFIG_PATH="$ROOT/config/programs.yaml"
export HEADLESS="${HEADLESS:-false}"
export USE_SYSTEM_CHROME=true
export PERSISTENT_PROFILE="${PERSISTENT_PROFILE:-true}"
export TZ="${TZ:-America/New_York}"
export PORT=8787
exec node --import tsx src/index.ts
