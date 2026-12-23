#!/bin/sh
# Builds dist/Firehogs.dmg: Firefox's own package, locally signed, in its usual disk image.
set -eu
cd "$(dirname "$0")/../engine"
identity=${FIREHOGS_SIGNING_IDENTITY:-Firehogs Local Signing}

./mach python -c '
import json, os
ver = os.environ.get("FIREHOGS_DISPLAY_VERSION") or json.load(open("../surfer.json", encoding="utf-8"))["brands"]["firehogs"]["release"]["displayVersion"]
open("browser/config/version_display.txt", "w", encoding="utf-8").write(ver)
'

# A full build stamps a new build ID, which makes an install drop Firefox's
# cached startup code from the previous build.
./mach build
./mach package
# Surfer's generated mozconfig puts the objdir here.
app=$(echo obj-hedgehog/dist/firehogs/*.app)
name=$(basename "$app" .app)
./mach macos-sign -c release -s "$identity" -a "$app"
brand=browser/branding/firehogs
mkdir -p ../dist
rm -f "../dist/$name.dmg"
./mach python -m mozbuild.action.make_dmg --volume-name "$name" --dsstore "$brand/dsstore" \
  --background "$brand/background.png" --icon "$brand/disk.icns" "$(dirname "$app")" "../dist/$name.dmg"
