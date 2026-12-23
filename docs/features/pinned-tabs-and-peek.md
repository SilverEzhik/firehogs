# Pinned Tabs & Peek

## Pinned Home

Pinned tabs remember the URL they had when pinned. Closing a pinned tab (`Cmd-W` or close button) resets it to that URL and clears its Back history, scroll position, and `sessionStorage` instead of removing the tab. Unpin a tab first to close it for good.

## Peek

Hovering a pinned tab (or choosing **Peek at Pinned Tab** from the tab context menu / app menu) shows recent activity from that site:

- Recent web notifications if the site has notification permission.
- Latest entries from the pinned page's RSS/Atom feed otherwise.
- If a pin has neither (or lookup takes over 1s), hover falls back to Firefox's normal tab preview.

Moving diagonally from a pin toward an open Peek popup keeps it open while crossing neighboring tabs.

## Implementation

`src/hedgehog/pinned-home/`, `src/hedgehog/pinned-peek/`.

- `PinnedHome.sys.mjs` stores the initial URL under `hedgehog-pinned-home` in `SessionStore` custom tab data (falling back to `browser.userTypedValue` if pinned while an initial `http`/`https`/`file` load is still on a blank URL). Reset calls `SessionStore.setTabState` with a single entry and strips `scroll`, `storage`, and `userTypedValue`, using a content principal that keeps container `originAttributes`.
- `PinnedPeek.sys.mjs` registers as a panel in Firefox's `TabHoverPanelSet` (`tab-hover-preview-mjs.patch`) with `consumeoutsideclicks="never"` so clicking a pin while Peek is open still selects the tab. `HoverIntent.sys.mjs` checks a screen-space corridor between pointer and popup, holding hover for up to 600ms across adjacent tabs.
- `NotificationParent-cpp.patch` fires `hedgehog-notification-created` with the notification's destination URL and callbacks. `PeekData.sys.mjs` and `NotificationHistory.sys.mjs` persist non-private notifications per origin in `hedgehog-notifications.json` (cleared on `browser:purge-session-history`).
- When notifications aren't permitted, `PeekChild.sys.mjs` finds `<link rel="alternate">` feeds and `PeekData.sys.mjs` parses plain-text summaries with `nsIParserUtils`.
