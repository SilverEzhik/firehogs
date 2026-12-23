# Miller Columns & Back-to-Parent

## Miller Columns

Toggle **Miller Columns** from the navbar button or tab context menu to view a tab's navigation history and child tabs opened by the page (`target=_blank` / `window.open`) side by side in horizontal columns.

- The active entry is the live page; earlier/later history entries show lightened snapshots you can click to jump back or forward.
- Column width is configurable in **Settings → Tabs and windows** (`about:preferences#hedgehog`).

## Close Child Tab on Back

Tabs opened from links remember their opener (`Cmd-T`, middle-click, and `Cmd-click` stay independent). Going Back past the first history entry of a link-opened tab closes it and returns focus to the parent tab.

## Implementation

`src/hedgehog/miller-columns/`, `src/hedgehog/common/WindowController.sys.mjs`.

- `Tabbrowser-sys-mjs.patch`, `tabsplitview-mjs.patch`, and `tabs-css.patch` extend Firefox's 2-tab `tab-split-view-wrapper` (marked `hedgehog-columns`) to hold N tabs, including pinned root tabs, and hide the 2-pane split-view menu items.
- Reparenting a `<browser>` in Gecko destroys its docshell, so `PanelLayout.sys.mjs` and `Columns.css` leave live tab panels in place in `gBrowser.tabpanels` and order live panels and static `.browserSidebarContainer` snapshot boxes with CSS `--hedgehog-order` and `--hedgehog-column-width`, updating DOM nodes in place so images don't re-decode and flash.
- `MillerColumns.sys.mjs` reads `browsingContext.sessionHistory` entries keyed as `${tabId}:${entry.navigationKey}` (skipping entries without user interaction, like Firefox's Back menu). `ColumnsChild.sys.mjs` / `ColumnsParent.sys.mjs` capture before `pointerdown` or `Enter` mutates an SPA page, and `prepareToChangeRemoteness` / `STATE_START` capture cross-document navigations while checking `documentURI` so stale frames aren't saved under the next entry.
- Link-opened tabs store `parentId` on their shared-tab record; `WindowController.back()` closes a tab with `!canGoBack` and reselects its live parent.
