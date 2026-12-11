#!/usr/bin/env bash
# Install a KeepAlive LaunchAgent so the booker survives Terminal/chat exits.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WRAPPER="$ROOT/scripts/run-host-launchd.sh"
PLIST_DST="$HOME/Library/LaunchAgents/com.courtbooker.host.plist"

chmod +x "$WRAPPER" "$ROOT/scripts/run-host.sh"
mkdir -p "$HOME/Library/LaunchAgents" "$ROOT/data"

cat > "$PLIST_DST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>com.courtbooker.host</string>
    <key>ProgramArguments</key>
    <array>
      <string>$WRAPPER</string>
    </array>
    <key>WorkingDirectory</key>
    <string>$ROOT</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$ROOT/data/host-booker.log</string>
    <key>StandardErrorPath</key>
    <string>$ROOT/data/host-booker.err.log</string>
  </dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/com.courtbooker.host" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_DST"
launchctl kickstart -k "gui/$(id -u)/com.courtbooker.host"

sleep 2
curl -sS -o /dev/null -w "UI HTTP %{http_code}\n" http://127.0.0.1:8787/ || true
echo "Installed LaunchAgent: com.courtbooker.host"
echo "Logs: $ROOT/data/host-booker.log"
echo "Stop with: launchctl bootout gui/\$(id -u)/com.courtbooker.host"
