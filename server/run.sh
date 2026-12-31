#!/usr/bin/env bash
# Start the colorizer on this machine (Mac mini / Linux PC). Safe to re-run.
set -e
cd "$(dirname "$0")/../Backend"
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -q -r requirements.txt torch torchvision

if command -v tailscale >/dev/null; then
  tailscale serve --bg 5000 >/dev/null 2>&1 || true   # private HTTPS for your devices only
  HOST=$(tailscale status --json | python3 -c "import json,sys;print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
  echo; echo "==> Paste this into the extension:  https://$HOST"; echo
else
  echo; echo "==> Tailscale not found. Local URL: http://localhost:5000  (install Tailscale to reach this from other devices)"; echo
fi
exec python -u app-stream.py --no-ssl --device auto
