#!/usr/bin/env bash
set -euo pipefail
ROOT="/Users/poleary/work/dev/pickleball/court-booker/court-booker"
export PATH="$ROOT/tools/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export HOST_PROXY_PORT="${HOST_PROXY_PORT:-8888}"
export HOST_PROXY_BIND=0.0.0.0
exec node "$ROOT/scripts/host-proxy.mjs"
