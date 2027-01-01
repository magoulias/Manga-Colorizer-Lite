# Start the colorizer on a Windows PC (NVIDIA GPU recommended). Run: powershell -ExecutionPolicy Bypass -File server\run.ps1
$ErrorActionPreference = "Stop"
Set-Location "$PSScriptRoot\..\Backend"
$Port = if ($env:PORT) { $env:PORT } else { 5050 }

if (-not (Test-Path .venv)) {
  python -m venv .venv
  & .\.venv\Scripts\Activate.ps1
  pip install -q -r requirements.txt gdown
  # NVIDIA GPU: install the CUDA build of PyTorch once (CPU build is installed if this fails)
  pip install -q torch torchvision --index-url https://download.pytorch.org/whl/cu121
  if ($LASTEXITCODE -ne 0) { pip install -q torch torchvision }
} else {
  & .\.venv\Scripts\Activate.ps1
}

if (-not (Test-Path networks\generator.zip)) {
  Write-Host "==> Downloading AlacGAN colorizer weights (~123 MB, one-time)..."
  if (-not (Get-Command gdown -ErrorAction SilentlyContinue)) { pip install -q gdown }
  gdown 1qmxUEKADkEM4iYLp1fpPLLKnfZ6tcF-t -O networks\generator.zip
}

if (Get-Command tailscale -ErrorAction SilentlyContinue) {
  tailscale serve --bg $Port | Out-Null
  $h = (tailscale status --json | ConvertFrom-Json).Self.DNSName.TrimEnd('.')
  Write-Host "`n==> Paste this into the extension:  https://$h  (or http://localhost:$Port locally)`n"
} else { Write-Host "`n==> Local URL: http://localhost:$Port  (install Tailscale to reach this from other devices)`n" }
python -u app-stream.py --no-ssl --device auto --port $Port
