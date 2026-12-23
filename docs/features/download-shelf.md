# Download Shelf

A bottom download bar per window (including minis), like Chrome's old download bar (pre-Chrome 115).

- Opens at the bottom of the window where a download starts, newest item on the left (capped at 15 items).
- Click a finished item to open it, or drag it straight out to Finder. Click an in-progress download to mark it to open when it finishes.
- Once every item on the shelf has been opened, moving the pointer off the shelf closes it.
- **Show All** (`Cmd-J`) closes the shelf and opens `about:downloads` in a tab.

## Implementation

`src/hedgehog/download-shelf/` (`DownloadShelf.sys.mjs`, `DownloadShelf.css`), `src/browser/components/downloads/DownloadsCommon-sys-mjs.patch`.

- A single `Downloads.ALL` view skips downloads started before process launch and maps each new download's `source.browsingContextId` to its originating window (matching regular/private mode, or falling back to the frontmost matching window if the originating mini is still on `about:blank` or already closed).
- `ShelfItem` subclasses `DownloadsViewUI.DownloadElementShell`, reusing Firefox's l10n, file-type icons, progress/status text, context menu commands, and unblock actions.
- `DownloadsCommon-sys-mjs.patch` disables Firefox's toolbar downloads panel autopopup. Items set `application/x-moz-file` on `dragstart` for Finder drag-out, and a capture-phase `mousemove` listener on the window closes the bar once every item has `opened === true` and the pointer is outside the shelf.
