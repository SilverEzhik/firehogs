#!/bin/sh
# Signs, notarizes, and publishes a GitHub release, then updates Casks/firehogs.rb.
# Follows the Firefox version in surfer.json (<ff>, then <ff>-1, <ff>-2, ...).
#
# Usage: tools/release.sh [/path/to/Firehogs.dmg]
set -eu

if [ $# -gt 1 ]; then
  echo "Usage: tools/release.sh [/path/to/Firehogs.dmg]" >&2
  exit 1
fi

input_dmg=""
if [ $# -eq 1 ]; then
  case "$1" in
    /*) input_dmg=$1 ;;
    *) input_dmg="$PWD/$1" ;;
  esac
  if [ ! -f "$input_dmg" ]; then
    echo "DMG not found: $input_dmg" >&2
    exit 1
  fi
fi

cd "$(dirname "$0")/.."

if ! git symbolic-ref -q HEAD >/dev/null; then
  echo "HEAD is detached; check out a branch before releasing." >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is not clean; commit or stash changes first." >&2
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "GitHub CLI (gh) is required: brew install gh && gh auth login" >&2
  exit 1
fi
gh auth status >/dev/null

remote_url=$(git remote get-url origin 2>/dev/null || true)
repo=$(printf '%s\n' "$remote_url" | sed -nE 's#^(https://github\.com/|ssh://git@github\.com/|git@github\.com:)([^/]+/[^/]+)/?$#\2#p' | sed 's/\.git$//')
if [ -z "$repo" ]; then
  echo "Could not parse GitHub owner/repo from origin remote ($remote_url)." >&2
  exit 1
fi

config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/firehogs"
keychain="$config_dir/firehogs-signing.keychain-db"
if [ ! -f "$keychain" ]; then
  echo "Signing keychain not found: $keychain (see docs/signing.md)" >&2
  exit 1
fi

profile=""
if [ -f "$config_dir/Firehogs.provisionprofile" ]; then
  profile="$config_dir/Firehogs.provisionprofile"
fi

base=$(/usr/bin/python3 -c 'import json; print(json.load(open("surfer.json", encoding="utf-8"))["version"]["version"])')
git fetch --tags origin --quiet

if ! git rev-parse -q --verify "refs/tags/v$base" >/dev/null; then
  version=$base
else
  max=0
  for t in $(git tag -l "v$base-*"); do
    rev=${t#"v$base-"}
    case "$rev" in
      ''|*[!0-9]*) continue ;;
    esac
    [ "$rev" -gt "$max" ] && max=$rev
  done
  version="$base-$((max + 1))"
fi
tag="v$version"

echo "Releasing Firehogs $version ($tag) to github.com/$repo..."

if [ -z "$input_dmg" ]; then
  npm test
  npm run proptest
  FIREHOGS_DISPLAY_VERSION="$version" ./tools/package.sh
  input_dmg="$PWD/dist/Firehogs.dmg"
fi

tmp=$(mktemp -d)
src_mnt="$tmp/src"
rw_mnt="$tmp/rw"
cleanup() {
  hdiutil detach "$src_mnt" >/dev/null 2>&1 || true
  hdiutil detach "$rw_mnt" >/dev/null 2>&1 || true
  security lock-keychain "$keychain" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "$profile" ]; then
  security cms -D -i "$profile" > "$tmp/profile.plist"
fi

tries=0
until security unlock-keychain "$keychain"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 5 ]; then
    echo "Failed to unlock $keychain after $tries attempts." >&2
    exit 1
  fi
  echo "Unlock failed, retrying ($((tries + 1))/5)..." >&2
done
identity=$(security find-identity -v -p codesigning "$keychain" | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -n 1)
if [ -z "$identity" ]; then
  echo "No valid 'Developer ID Application' identity found in $keychain" >&2
  exit 1
fi

mkdir "$src_mnt" "$rw_mnt"
hdiutil attach -readonly -nobrowse -mountpoint "$src_mnt" "$input_dmg" >/dev/null
hdiutil create -quiet -size 800m -fs HFS+ -volname Firehogs "$tmp/rw.dmg"
hdiutil attach -readwrite -nobrowse -mountpoint "$rw_mnt" "$tmp/rw.dmg" >/dev/null
ditto "$src_mnt" "$rw_mnt"
hdiutil detach "$src_mnt" >/dev/null
if [ -f "$rw_mnt/.VolumeIcon.icns" ]; then
  xcrun SetFile -a C "$rw_mnt"
fi

app="$rw_mnt/Firehogs.app"
if [ ! -d "$app" ]; then
  echo "Firehogs.app not found in $input_dmg" >&2
  exit 1
fi
xattr -cr "$app"
find "$app" -exec /usr/bin/codesign --remove-signature {} \; >/dev/null 2>&1 || true
rm -f "$app/Contents/embedded.provisionprofile"

/usr/bin/python3 - "$tmp" "$app/Contents/Info.plist" "${profile:+$tmp/profile.plist}" <<'PY'
import datetime, pathlib, plistlib, sys

tmp = pathlib.Path(sys.argv[1])
with open(sys.argv[2], "rb") as f:
    bundle_id = plistlib.load(f)["CFBundleIdentifier"]
prof_arg = sys.argv[3]

with (tmp / "plugin-container.plist").open("wb") as f:
    plistlib.dump({"com.apple.security.cs.allow-jit": True}, f)
with (tmp / "media-plugin.plist").open("wb") as f:
    plistlib.dump({"com.apple.security.cs.disable-library-validation": True}, f)

browser_ent = {
    "com.apple.security.cs.disable-library-validation": True,
    "com.apple.security.cs.allow-jit": True,
    "com.apple.security.device.audio-input": True,
    "com.apple.security.device.camera": True,
    "com.apple.security.device.usb": True,
    "com.apple.security.personal-information.location": True,
    "com.apple.security.smartcard": True,
}
if prof_arg:
    with open(prof_arg, "rb") as f:
        prof = plistlib.load(f)
    exp = prof.get("ExpirationDate")
    now_utc = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    if exp is not None and exp.replace(tzinfo=None) <= now_utc:
        sys.exit(f"Provisioning profile expired on {exp.isoformat()}Z")
    ent = prof.get("Entitlements", {})
    app_id = ent.get("com.apple.application-identifier") or ent.get("application-identifier")
    team, sep, suffix = (app_id or "").partition(".")
    teams = prof.get("TeamIdentifier") or []
    if not sep or suffix != bundle_id or (teams and team not in teams):
        sys.exit(f"Profile application-identifier ({app_id!r}) does not match {bundle_id}")
    if not ent.get("com.apple.developer.web-browser.public-key-credential"):
        sys.exit("Profile does not grant com.apple.developer.web-browser.public-key-credential")
    browser_ent["com.apple.application-identifier"] = app_id
    browser_ent["com.apple.developer.web-browser.public-key-credential"] = True

with (tmp / "browser.plist").open("wb") as f:
    plistlib.dump(browser_ent, f)
PY

sign() {
  /usr/bin/codesign --force --options runtime --timestamp --keychain "$keychain" --sign "$identity" "$@"
}

if [ -d "$app/Contents/MacOS/plugin-container.app" ]; then
  sign --entitlements "$tmp/plugin-container.plist" "$app/Contents/MacOS/plugin-container.app"
fi
if [ -d "$app/Contents/MacOS/media-plugin-helper.app" ]; then
  sign --entitlements "$tmp/media-plugin.plist" "$app/Contents/MacOS/media-plugin-helper.app"
fi

for item in \
  "$app/Contents/MacOS/crashhelper" \
  "$app/Contents/MacOS/crashreporter.app" \
  "$app/Contents/MacOS/updater.app/Contents/Frameworks/UpdateSettings.framework" \
  "$app/Contents/MacOS/updater.app" \
  "$app/Contents/MacOS/gpu-helper.app" \
  "$app/Contents/Library/LaunchServices/org.mozilla.updater" \
  "$app/Contents/Library/LaunchServices/org.mozilla.dmgInstallHelper" \
  "$app/Contents/MacOS/XUL" \
  "$app/Contents/MacOS/pingsender" \
  "$app/Contents/MacOS/nmhproxy" \
  "$app/Contents/MacOS/"*.dylib \
  "$app/Contents/Resources/gmp-clearkey/"*/*.dylib \
  "$app/Contents/Frameworks/ChannelPrefs.framework"
do
  if [ -e "$item" ]; then
    sign "$item"
  fi
done

if [ -n "$profile" ]; then
  cp "$profile" "$app/Contents/embedded.provisionprofile"
  chmod 0644 "$app/Contents/embedded.provisionprofile"
fi
sign --entitlements "$tmp/browser.plist" "$app"
/usr/bin/codesign -vv --deep --strict "$app"

hdiutil detach "$rw_mnt" >/dev/null
mkdir -p dist
dmg="$tmp/Firehogs.dmg"
hdiutil convert "$tmp/rw.dmg" -quiet -format UDZO -imagekey zlib-level=9 -o "$dmg"
/usr/bin/codesign --force --timestamp --keychain "$keychain" --sign "$identity" "$dmg"
xcrun notarytool submit "$dmg" --keychain "$keychain" --keychain-profile firehogs-notary --wait
security lock-keychain "$keychain"
xcrun stapler staple "$dmg"
mv -f "$dmg" dist/Firehogs.dmg
dmg="dist/Firehogs.dmg"

sha=$(shasum -a 256 "$dmg" | awk '{print $1}')

git tag "$tag"
git push origin HEAD "refs/tags/$tag"
gh release create "$tag" "$dmg" --repo "$repo" --title "Firehogs $version" --generate-notes

cat > Casks/firehogs.rb <<EOF
cask "firehogs" do
  version "$version"
  sha256 "$sha"

  url "https://github.com/$repo/releases/download/v#{version}/Firehogs.dmg"
  name "Firehogs"
  desc "macOS Firefox fork with shared tabs, minis, Miller columns, and Live Text"
  homepage "https://github.com/$repo"

  auto_updates false
  depends_on arch: :arm64

  app "Firehogs.app"

  zap trash: [
    "~/Library/Application Support/Firehogs",
    "~/Library/Caches/Firehogs",
    "~/Library/Caches/Mozilla/updates/Applications/Firehogs",
    "~/Library/Preferences/jp.ezhik.firehogs.plist",
    "~/Library/Saved Application State/jp.ezhik.firehogs.savedState",
  ]
end
EOF

/usr/bin/python3 - "$version" <<'PY'
import json, sys
with open("surfer.json", encoding="utf-8") as f:
    cfg = json.load(f)
cfg["brands"]["firehogs"]["release"]["displayVersion"] = sys.argv[1]
with open("surfer.json", "w", encoding="utf-8") as f:
    json.dump(cfg, f, indent=2)
    f.write("\n")
PY

git add Casks/firehogs.rb surfer.json
git commit -m "Release $version"
git push origin HEAD
echo "Released $tag (sha256: $sha)."
