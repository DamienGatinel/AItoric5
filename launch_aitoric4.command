#!/bin/bash
# ────────────────────────────────────────────────────────────────────────
# Lance AItoric 4 (évaluateur torique réaliste PSF/optotype) — port 8770.
# Double-clic dans le Finder pour démarrer.
# ────────────────────────────────────────────────────────────────────────
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
PORT=8770
URL="http://localhost:${PORT}/index.html"
echo "  AItoric 4 launcher — $(date '+%Y-%m-%d %H:%M:%S')"
if lsof -iTCP:${PORT} -sTCP:LISTEN -n -P >/dev/null 2>&1; then
  echo "▸ Serveur déjà actif sur ${PORT} — j'ouvre l'URL."
  open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"; exit 0
fi
echo "▸ Démarrage serveur HTTP port ${PORT} ..."
python3 -m http.server "$PORT" --bind 127.0.0.1 >/tmp/aitoric3_server.log 2>&1 &
SERVER_PID=$!
cleanup() { kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; }
trap cleanup INT TERM EXIT
for i in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null "$URL" && break; sleep 0.5; done
echo "  ✓ AItoric 4 sur ${URL} — Ctrl-C pour stopper."
open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"
wait "$SERVER_PID"
