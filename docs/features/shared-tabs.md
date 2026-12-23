# Shared Tabs

Regular windows share one tab list instead of keeping separate tabs per window.

- Only one window holds a tab's live page; other windows show a dimmed snapshot until you select it there, which moves the page over without reloading.
- Closing a window leaves your tabs intact. Closing a tab removes it across all regular windows.
- `Cmd-N` opens a new window on your current tab. **Close All Windows Except This One** (app menu) pulls live tabs into the active window and closes the rest.
- Private windows stay isolated from the shared set and from each other.
- Extensions see each shared tab once rather than a copy per window, so tab wranglers, auto-closers, and duplicate-tab closers don't misbehave.
- With horizontal tabs, the tab bar hides when only one tab is open (toggle in **Settings → Tabs and windows**, `about:preferences#hedgehog`).

## Implementation

`src/hedgehog/single-browser/`, `src/hedgehog/common/Snapshots.sys.mjs`, `src/hedgehog/close-other-windows/WindowCommands.sys.mjs`.

Every shared tab gets a `hedgehog-logical-id` in `SessionStore` custom tab data. One window owns the live `<browser>` (`hedgehog-owner`), while other regular windows keep `about:blank` mirror tabs synced for order, title, icon, pinned state, split-view membership, and container `userContextId`.

Selecting a mirror moves ownership with `gBrowser.swapBrowsers`. `Tabbrowser-sys-mjs.patch` swaps `permanentKey` before `swapDocShells` so `SetCrossGroupEmbedderElement` caches the right key; `SharedTabs.sys.mjs` keeps a renderer snapshot (`Snapshots.sys.mjs` + `PageThumbsStorage`) over the pane until remote `MozAfterPaint` fires.

`SharedSession.sys.mjs` hooks `SessionSaver`, `SessionStartup`, and `SessionStore` (including last-regular-window close) to store one deduplicated `hedgehogTabs` array in Firefox's session file. On startup, the first regular window gets the real tab states and remaining windows get blank mirrors.

`ExtensionTabs.sys.mjs` (`ext-browser-js.patch`, `ext-tabs-js.patch`) exposes only each shared tab's live owner to WebExtensions. `TabTracker` maps every copy of a shared tab to one extension tab ID (`_sharedIds`/`_sharedKeys`, cleared only on `tab-removed`), resolves `getTab` to the live owner, denies mirrors in `canAccessTab`, and drops mirror `emitActivated`/`emitCreated`/`emitRemoved` calls (plus `tabs.onUpdated` events where `getWrapper` returns null). Cross-window ownership handoffs notify `hedgehog-tab-owner-changed`, emitting `tab-adopted`/`tab-detached` with the previous owner's window and index (passing the new owner as `nativeTab`) and `emitActivated` if selected. `ExtensionTabs.discarded` also checks the `pending` attribute, because a shared tab keeps its panel for its snapshot after unloading; `ext-tabs-js.patch` listens for `SSTabRestoring` to report `discarded` changes when a shared tab reloads without replacing its browser.
