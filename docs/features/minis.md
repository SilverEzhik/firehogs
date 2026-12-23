# Minis

Temporary modal windows for quick link detours, attached to the window you opened them from.

- `http`/`https` links opened from other apps attach over the calling app's window without raising a full browser window.
- Force-Clicking a link inside Firehogs opens it in an attached mini (Force-Clicking plain text still runs macOS Look Up). You can also right-click a tab → **Open in Mini Window**.
- Each calling window gets at most one mini; opening more links from the same window adds tabs to that mini.
- Drag a mini's toolbar past the snap threshold to tear it off into a standalone window, or use its put-back button to move its tabs into Firehogs.
- Pressing Back on a mini tab's first page closes it (and closes the mini when it's the last tab). Links that immediately start a file download close the empty mini.

## Implementation

`src/hedgehog/mini-window/`, `src/hedgehog/force-click/`, `src/hedgehog/common/mac/`.

`MiniWindows.sys.mjs` wraps windows in Firefox's `MiniWindow` chrome, sets `macfloatsoverfullscreen="true"`, and removes `persist` so mini bounds don't overwrite saved window geometry. `SessionStore-sys-mjs.patch` treats minis like private/taskbar windows during `initializeWindow`, keeping `SessionStartup.state` for later instead of restoring the full session into a mini that launched the app.

When Firehogs loses focus, `HedgehogLinks.mm` parks an invisible 1×1 `NSWindowStyleMaskNonactivatingPanel` (`HedgehogStandIn`) as key/main window so macOS link activation doesn't raise a regular browser window behind the caller, and captures the caller's PID and `CGWindowID` from the Apple Event (`keySenderPIDAttr`).

`HedgehogNativeMac.mm` attaches internal minis as AppKit child windows and external minis as non-activating panels polling WindowServer bounds. External tracking pauses during Mission Control animations, adopts the caller app's next window if a link came from a closing dialog, and suspends during DOM fullscreen. Dragging the toolbar applies spring resistance up to 84pt before handing off to `performWindowDragWithEvent:`.

For Force Click, `ForceClick.sys.mjs` intercepts `MozPressTapGesture`, walks nested iframe `BrowsingContext`s (up to depth 16) via `ForceClickChild.sys.mjs` to hit-test a link, and runs `cmd_lookUpDictionary` when none is hit.
