#!/bin/bash
# Builds dist/HUD-Monitor-Setup-<version>.exe (needs makensis: apt install nsis / choco install nsis)
set -e
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
npm run dist
APPDIR="dist/HUD Monitor-win32-x64"
find "$APPDIR/locales" -type f ! -name 'en-US.pak' ! -name 'de.pak' ! -name 'fa.pak' -delete
cp README.md "$APPDIR/"
makensis -V2 -DAPPDIR="$(pwd)/$APPDIR" -DVERSION="$VERSION" -DOUTFILE="$(pwd)/dist/HUD-Monitor-Setup-$VERSION.exe" build/installer.nsi
ls -la "dist/HUD-Monitor-Setup-$VERSION.exe"
