#!/usr/bin/env bash
# After an update macOS can ask for the person's password before the saved hub key may be opened. Nobody answers here,
# and Toolstat must still show its window and read the history.
# usage: scripts/verify/mac-password.sh <Toolstat.app>     on a throwaway Mac: the question stays on the screen
set -euo pipefail
[ -n "${CI:-}" ] || { echo "only on a throwaway Mac: it leaves a password question on the screen"; exit 2; }
APP=$1; DATA=$(mktemp -d); LOG=$DATA/logs/toolstat.log
# An item that another program made stands for the one an older Toolstat made: macOS asks before Toolstat may open it.
security delete-generic-password -s "Toolstat Safe Storage" >/dev/null 2>&1 || true
security add-generic-password -a "Toolstat Key" -s "Toolstat Safe Storage" -w "bWFkZSB1cCBrZXkgMDEyMw=="
mkdir -p "$DATA/history/p"
echo '{"type":"assistant","uuid":"u1","timestamp":"2026-12-23T06:00:00Z","requestId":"r1","sessionId":"s","cwd":"/p","message":{"model":"claude-opus-5-5","id":"m1","type":"message","role":"assistant","content":[],"usage":{"input_tokens":7,"output_tokens":5}}}' > "$DATA/history/p/s.jsonl"
echo "{\"hubUrl\":\"https://hub.example\",\"folders\":[{\"path\":\"$DATA/history\",\"kind\":\"claude\",\"enabled\":true}]}" > "$DATA/settings.json"
echo "{\"https://hub.example\":{\"enc\":\"$(printf 'v10%s' 0123456789abcdef | base64)\",\"last4\":\"abcd\",\"savedAt\":1}}" > "$DATA/hub-key.json"
TOOLSTAT_DATA_DIR=$DATA "$APP/Contents/MacOS/Toolstat" >/dev/null 2>&1 & PID=$!
trap 'kill -9 $PID 2>/dev/null; pkill -x SecurityAgent; rm -rf "$DATA"' EXIT
for _ in $(seq 1 30); do sleep 2; grep -q '"history-read"' "$LOG" 2>/dev/null && break; done
pgrep -x SecurityAgent >/dev/null || { echo "FAIL macOS did not ask, so this proves nothing"; exit 1; }
grep -q '"window-loaded"' "$LOG" || { echo "FAIL the window stays empty while macOS asks for the password"; exit 1; }
grep -q '"records":1' "$LOG" || { echo "FAIL the history is not read while macOS asks for the password"; exit 1; }
echo "PASS the window shows and the history is read while macOS asks for the password"
