#!/usr/bin/env bash
# Start Xvfb + x11vnc + noVNC for in-cluster headed Chrome / Cloudflare login.
# Used when ENABLE_NOVNC=true (see cluster-entrypoint.sh).
set -euo pipefail

DISPLAY_NUM="${DISPLAY_NUM:-99}"
export DISPLAY=":${DISPLAY_NUM}"
NOVNC_PORT="${NOVNC_PORT:-6080}"
VNC_PORT="${VNC_PORT:-5900}"
NOVNC_SRC="${NOVNC_SRC:-/usr/share/novnc}"
NOVNC_WEB="${NOVNC_WEB:-/tmp/court-booker-novnc}"
GEOMETRY="${XVFB_GEOMETRY:-1280x900x24}"

mkdir -p /tmp/.X11-unix /tmp/court-booker-display "$NOVNC_WEB"
chmod 1777 /tmp/.X11-unix 2>/dev/null || true

# Ubuntu noVNC ships vnc.html (no index.html) — stage a copy with a root redirect.
if [[ -d "$NOVNC_SRC" ]]; then
  cp -a "$NOVNC_SRC"/. "$NOVNC_WEB"/
  if [[ ! -e "$NOVNC_WEB/index.html" && -f "$NOVNC_WEB/vnc.html" ]]; then
    ln -sfn vnc.html "$NOVNC_WEB/index.html"
  fi
fi

if ! pgrep -f "Xvfb :${DISPLAY_NUM}" >/dev/null 2>&1; then
  echo "Starting Xvfb on DISPLAY=${DISPLAY} (${GEOMETRY})"
  Xvfb "${DISPLAY}" -screen 0 "${GEOMETRY}" -ac +extension RANDR \
    >"/tmp/court-booker-display/xvfb.log" 2>&1 &
  sleep 1
fi

if ! pgrep -f "x11vnc.*:${DISPLAY_NUM}" >/dev/null 2>&1; then
  echo "Starting x11vnc on port ${VNC_PORT}"
  x11vnc -display "${DISPLAY}" -rfbport "${VNC_PORT}" -forever -shared -nopw \
    -xkb -noxdamage -ncache 10 -ncache_cr \
    >"/tmp/court-booker-display/x11vnc.log" 2>&1 &
  sleep 1
fi

if ! pgrep -f "websockify.*${NOVNC_PORT}" >/dev/null 2>&1; then
  echo "Starting noVNC/websockify on port ${NOVNC_PORT}"
  if [[ ! -d "${NOVNC_WEB}" ]]; then
    echo "WARN: ${NOVNC_WEB} missing — websockify will still proxy VNC"
  fi
  websockify --web="${NOVNC_WEB}" "${NOVNC_PORT}" "localhost:${VNC_PORT}" \
    >"/tmp/court-booker-display/novnc.log" 2>&1 &
  sleep 1
fi

echo "Display stack ready (DISPLAY=${DISPLAY}, noVNC=${NOVNC_PORT})"
