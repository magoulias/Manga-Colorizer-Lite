#!/usr/bin/env bash
# Build the Firefox add-on package: dist/manga-colorizer-lite-<version>.xpi
set -e
cd "$(dirname "$0")/Frontend-Firefox"
V=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
mkdir -p ../dist && rm -f "../dist/manga-colorizer-lite-$V.xpi"
zip -qr "../dist/manga-colorizer-lite-$V.xpi" . -x "*.DS_Store" "README.md"
echo "built dist/manga-colorizer-lite-$V.xpi"
