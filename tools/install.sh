#!/bin/sh
# Replaces /Applications/Firehogs.app with the app in dist/Firehogs.dmg.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
app=/Applications/Firehogs.app
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

# Telling a closed app to quit would launch it.
if pgrep -f "^$app/" >/dev/null; then
  osascript -e 'tell application id "jp.ezhik.firehogs" to quit' || true
  while pgrep -f "^$app/" >/dev/null; do sleep 1; done
fi
# Build copies would otherwise compete for links and Set as Default.
if [ -d "$root/engine/obj-hedgehog/dist" ]; then
  find "$root/engine/obj-hedgehog/dist" -name '*.app' -prune -exec "$lsregister" -u {} \;
fi
mount=$(mktemp -d)
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$root/dist/Firehogs.dmg" >/dev/null
rm -rf "$app"
ditto "$mount/Firehogs.app" "$app"
hdiutil detach "$mount" >/dev/null
"$lsregister" -f -R "$app"
