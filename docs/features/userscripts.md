# Userscripts

Firehogs bundles a patched [FireMonkey](https://github.com/erosman/firemonkey) that loads `.js` userscripts and `.css` userstyles read-only from a local folder so you can edit them in your own editor.

- Default folder: `~/Library/Application Support/Firehogs/Userscripts` (created if missing).
- You can pick another folder in FireMonkey Options (for example an iCloud Drive folder shared with Safari's [Userscripts](https://github.com/quoid/userscripts) app).
- File edits, additions, and deletions in the top level of that folder apply live; FireMonkey still handles per-script enable toggles and `GM_*` storage.

## Implementation

`src/hedgehog/userscripts/`, `tools/addons.sh`.

`tools/addons.sh` unpacks upstream FireMonkey v3.9 (`8da260de`) into `engine/hedgehog/userscripts/firemonkey` on `npm run import`, and Surfer overlays the 9 patches and 5 added files in `src/hedgehog/userscripts/firemonkey/`.

`firehogs/api.js` and `firehogs/schema.json` expose a `browser.userscriptsFolder` WebExtension Experiment (`list`, `choose`, `reveal`, `onChanged`) backed by `UserscriptsFolder.sys.mjs` and a macOS `FSEventStream` in `HedgehogNativeMac.mm` (`hedgehog-userscripts-changed`).

On change, `content/folder.js` parses each top-level `.js`/`.css` file's metadata header and updates FireMonkey's `browser.storage.local` entry under `_${data.name}` with `autoUpdate = false`. Existing enable flags, user match overrides, and `GM_*` storage are preserved, while entries whose files were removed or renamed are deleted.
