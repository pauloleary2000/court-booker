#!/usr/bin/env bash
# Keep the Mac-side CONNECT proxy alive for Podman egress.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WRAPPER="$ROOT/scripts/run-host-proxy-launchd.sh"
PLIST_DST="$HOME/Library/LaunchAgents/com.courtbooker.hostproxy.plist"

chmod +x "$WRAPPER"
mkdir -p "$HOME/Library/LaunchAgents" "$ROOT/data"

cat > "$PLIST_DST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>com.courtbooker.hostproxy</string>
    <key>ProgramArguments</key>
    <array>
      <string>$WRAPPER</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$ROOT/data/host-proxy.log</string>
    <key>StandardErrorPath</key>
    <string>$ROOT/data/host-proxy.err.log</string>
  </dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/com.courtbooker.hostproxy" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_DST"
launchctl kickstart -k "gui/$(id -u)/com.courtbooker.hostproxy"
sleep 1
curl -sS -o /dev/null -w "proxy_port_check=%{http_code}\n" --connect-timeout 2 http://127.0.0.1:8888/ || true
echo "Installed host proxy LaunchAgent on :8888"
echo "Stop with: launchctl bootout gui/\$(id -u)/com.courtbooker.hostproxy"
