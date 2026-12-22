#!/usr/bin/env bash
# OpenShift / container entrypoint: optional noVNC display, then the booker.
set -euo pipefail

# Chromium / fontconfig need writable caches under OpenShift random UIDs
export HOME="${HOME:-/tmp}"
mkdir -p /tmp/.cache /tmp/.fontconfig /tmp/.config
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/tmp/.cache}"
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-/tmp/.config}"

# Drop stale Chrome profile locks from prior crashes (PVC-backed user-data-dir)
if [[ -d "${DATA_DIR:-/app/data}/profiles" ]]; then
  find "${DATA_DIR:-/app/data}/profiles" -name 'SingletonLock' -delete 2>/dev/null || true
  find "${DATA_DIR:-/app/data}/profiles" -name 'SingletonCookie' -delete 2>/dev/null || true
  find "${DATA_DIR:-/app/data}/profiles" -name 'SingletonSocket' -delete 2>/dev/null || true
fi

if [[ "${ENABLE_NOVNC:-false}" == "true" ]]; then
  # shellcheck disable=SC1091
  source /app/scripts/cluster-display.sh
  export DISPLAY="${DISPLAY:-:99}"
  # Headed Chromium needs a display; leave HEADLESS as set by the Deployment.
  # For Cloudflare bootstrap, set HEADLESS=false and open the noVNC Route.
fi

exec "$@"
