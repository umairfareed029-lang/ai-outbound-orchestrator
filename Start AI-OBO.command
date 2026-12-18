#!/bin/bash
# AI Outbound Orchestrator: double-click to start on macOS.
# Keep this window open while you use the app. Close it (or press Ctrl+C) to stop the app.
cd "$(dirname "$0")" || exit 1
clear
echo "=============================================="
echo "   AI Outbound Orchestrator (AI-OBO) 1.0"
echo "=============================================="
if ! command -v node >/dev/null 2>&1; then
  echo
  echo "Node.js is not installed on this Mac."
  echo "Install the LTS version from https://nodejs.org (the download page opens now),"
  echo "then double-click this file again."
  open "https://nodejs.org/en/download" 2>/dev/null
  read -r -p "Press Enter to close this window." _
  exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Node.js 20 or newer is needed. This Mac has $(node -v). Please install the LTS version from https://nodejs.org"
  open "https://nodejs.org/en/download" 2>/dev/null
  read -r -p "Press Enter to close this window." _
  exit 1
fi
export PORT="${PORT:-4000}"
export SEED_DEMO="${SEED_DEMO:-1}"
# open the browser as soon as the app answers
(
  for _ in $(seq 1 180); do
    sleep 1
    if curl -fs "http://127.0.0.1:${PORT}/api/v1/health" >/dev/null 2>&1; then
      open "http://localhost:${PORT}"
      break
    fi
  done
) &
node server/index.js
echo
read -r -p "The app has stopped. Press Enter to close this window." _
