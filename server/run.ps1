# Start the colorizer on a Windows PC (NVIDIA GPU recommended). Run: powershell -ExecutionPolicy Bypass -File server\run.ps1
$ErrorActionPreference = "Stop"
Set-Location "$PSScriptRoot\..\Backend"
if (-not (Test-Path .venv)) { python -m venv .venv }
& .\.venv\Scripts\Activate.ps1
pip install -q -r requirements.txt
# NVIDIA GPU: install the CUDA build of PyTorch once (CPU build is installed if this fails)
python -c "import torch" 2>$null; if ($LASTEXITCODE -ne 0) { pip install -q torch torchvision --index-url https://download.pytorch.org/whl/cu121 }

if (Get-Command tailscale -ErrorAction SilentlyContinue) {
  tailscale serve --bg 5000 | Out-Null
  $h = (tailscale status --json | ConvertFrom-Json).Self.DNSName.TrimEnd('.')
  Write-Host "`n==> Paste this into the extension:  https://$h`n"
} else { Write-Host "`n==> Tailscale not found. Local URL: http://localhost:5000`n" }
python -u app-stream.py --no-ssl --device auto
