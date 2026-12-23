# Global Shortcuts

OS-wide macOS hotkeys configured under **Settings → Tabs and windows** (`about:preferences#hedgehog`):

- **Focus address bar**: activates the last used Firehogs window (opening a new window if none are open, or detaching/revealing a hidden mini) and selects the URL bar.
- **Copy current URL**: copies the active tab's URL to the clipboard in the background (even after the last window is closed, using the last active URL).

Shortcuts require at least one of Command, Option, or Control.

## Implementation

`src/hedgehog/global-shortcuts/GlobalShortcuts.sys.mjs`, `src/hedgehog/custom-settings/`, `src/hedgehog/common/mac/HedgehogNativeMac.mm`.

- `Settings.sys.mjs` registers the `Tabs and windows` (`#hedgehog`) category with Firefox's `SettingPaneManager` (defined in `SettingsPane.mjs`, supporting classic and redesigned `about:preferences` plus Settings search). Shortcut rows use Firefox's built-in key capture input and store bindings as `"<carbonModifiers> <domCode> <macSymbols>"` (e.g. `"6400 KeyK ⌃⌥⌘K"`).
- `HedgehogNativeMac.mm` maps DOM `code` strings to Mac virtual key codes through Gecko's `TISInputSourceWrapper::ComputeGeckoCodeNameIndex` and registers OS hotkeys with Carbon `RegisterEventHotKey`, rolling back to the previous bindings if a shortcut is already taken.
- `GlobalShortcuts.sys.mjs` remembers the last focused browser window (`WeakRef`) and its selected tab's live URL (`SharedTabs.liveTab`), and calls `MiniWindows.revealForAddressFocus` before focusing `gURLBar` when the target window is a hidden caller-attached mini.
