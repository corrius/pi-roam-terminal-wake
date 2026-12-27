#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cli=${PI_ROAM_CLI:-$HOME/.local/bin/pi-roam}
tmp=$(mktemp -d)
port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
"$cli" server --dir "$tmp/state" --host 127.0.0.1 --port "$port" >"$tmp/log" 2>&1 & pid=$!
cleanup() { kill "$pid" 2>/dev/null || true; wait "$pid" || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
for _ in {1..80}; do curl -q --noproxy '*' -fs -o /dev/null "http://127.0.0.1:$port/" && break; sleep .25; done
kill -0 "$pid"
"$cli" plugin install "$PWD" --yes --dir "$tmp/state"
"$cli" plugin list --dir "$tmp/state" | grep terminalwake
