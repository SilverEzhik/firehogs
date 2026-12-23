#!/bin/sh
# Puts the bundled add-ons in engine/: upstream FireMonkey, to which
# `surfer import` then adds Firehogs's own files and patches from
# src/hedgehog/userscripts/firemonkey, and uBlock Origin's latest release.
set -eu
cd "$(dirname "$0")/.."
rev=8da260defe9857d4c8461f8fb78a18ee22f9e62f # v3.9
cache=.cache/firemonkey
dest=engine/hedgehog/userscripts/firemonkey

if ! git -C $cache cat-file -e $rev 2>/dev/null; then
  git init -q $cache
  git -C $cache fetch -q --depth 1 https://github.com/erosman/firemonkey $rev
fi
rm -rf $dest
mkdir -p $dest
git -C $cache archive $rev src | tar -x --strip-components 1 -C $dest
git -C $cache show $rev:LICENSE > $dest/LICENSE

# A new engine/, as after `npm run sync`, gets the release current then.
ublock=engine/hedgehog/distribution/uBlock0@raymondhill.net.xpi
[ -f $ublock ] && [ ! -L $ublock ] ||
  curl -fsSL -o $ublock --create-dirs --remove-on-error \
    https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi
