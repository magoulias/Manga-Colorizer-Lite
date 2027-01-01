#!/usr/bin/env bash
# Start the colorizer on this machine (Mac / Linux PC). Safe to re-run.
set -e
cd "$(dirname "$0")/../Backend"
PORT="${PORT:-5050}"

if [ ! -d .venv ]; then
  python3 -m venv .venv
  . .venv/bin/activate
  pip install -q -r requirements.txt torch torchvision gdown
else
  . .venv/bin/activate
fi

if [ ! -f networks/generator.zip ]; then
  echo "==> Downloading AlacGAN colorizer weights (~123 MB, one-time)..."
  command -v gdown >/dev/null || pip install -q gdown
  gdown 1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t -O networks/generator.zip
fi

if command -v tailscale >/dev/null; then
  tailscale serve --bg "$PORT" >/dev/null 2>&1 || true   # private HTTPS for your devices only
  HOST=$(tailscale status --json | python3 -c "import json,sys;print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
  echo; echo "==> Paste this into the extension:  https://$HOST  (or http://localhost:$PORT locally)"; echo
else
  echo; echo "==> Local URL: http://localhost:$PORT  (install Tailscale to reach this from other devices)"; echo
fi
exec python -u app-stream.py --no-ssl --device auto --port "$PORT"
