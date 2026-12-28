#!/usr/bin/env bash
# Install the .deb on a bare Debian (a throwaway container) and go through first run: one Start click to Limits.
# usage: scripts/verify/clean-linux.sh <toolstat_*.deb>     needs Docker; exits 1 when the app does not get there
set -euo pipefail
DEB=$(realpath "$1"); NAME=toolstat-clean-$$
trap 'docker rm -f "$NAME" >/dev/null 2>&1' EXIT
docker run -d --name "$NAME" --shm-size=1g -v "$DEB:/app.deb:ro" -v "$(realpath "$(command -v node)"):/usr/local/bin/node:ro" debian:trixie-slim sleep 900 >/dev/null
docker exec -i "$NAME" bash -e <<'ROOT'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
# The package first and alone: a library another program brings along would hide one the package forgot.
apt-get install -y -qq /app.deb >/tmp/apt.log 2>&1 || { tail -5 /tmp/apt.log; exit 1; }
MISSING=$(ldd /opt/Toolstat/toolstat | grep "not found" || true)
[ -z "$MISSING" ] || { echo "FAIL the package does not bring:"; echo "$MISSING"; exit 1; }
apt-get install -y -qq xvfb >/tmp/apt.log 2>&1
useradd -m u
ROOT
docker exec -i -u u "$NAME" bash <<'USER'
mkdir -p ~/.claude/projects/p
echo '{"type":"assistant","uuid":"u1","timestamp":"2026-12-23T06:00:00Z","requestId":"r1","sessionId":"s","cwd":"/home/u/p","message":{"model":"claude-opus-5-5","id":"m1","type":"message","role":"assistant","content":[],"usage":{"input_tokens":7,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":3}}}' > ~/.claude/projects/p/s.jsonl
cat > /tmp/drive.js <<'JS'
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let page;
  for (let i = 0; i < 30 && !page; i++) { await wait(1000); page = await fetch("http://127.0.0.1:9333/json/list").then((r) => r.json()).then((l) => l.find((t) => t.type === "page"), () => null); }
  if (!page) { console.log("FAIL the app did not start"); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl), replies = new Map(); let id = 0;
  ws.onmessage = (m) => { const d = JSON.parse(m.data); replies.get(d.id)?.(d.result?.result?.value); };
  await new Promise((r) => { ws.onopen = r; });
  const run = (expression) => new Promise((r) => { replies.set(++id, r); ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } })); });
  const until = async (name, words) => {
    for (let i = 0; i < 20; i++) { const text = String(await run("document.body.innerText")); if (words.every((w) => text.includes(w))) return console.log(`PASS ${name}`); await wait(500); }
    console.log(`FAIL ${name}: expected ${words.join(", ")}`); process.exit(1);
  };
  await until("first run names the tool it found", ["Claude Code", "Start"]);
  await run('[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Start").click()');
  await until("one click opens Limits with the history read", ["Limits", "1 responses"]);
  process.exit(0);
})();
JS
xvfb-run -a /opt/Toolstat/toolstat --no-sandbox --remote-debugging-port=9333 >/tmp/app.log 2>&1 &
node /tmp/drive.js || { tail -3 /tmp/app.log; exit 1; }
USER
