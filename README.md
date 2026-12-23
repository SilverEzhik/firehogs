# Firehogs

A small macOS Firefox fork that keeps stock Firefox UI and adds things I miss from Arc, Zen, Safari, and old Chrome.

- **[Shared tabs](docs/features/shared-tabs.md)**: Regular windows share one tab list; focusing a tab moves its live page over without reloading.
- **[Pinned tabs & Peek](docs/features/pinned-tabs-and-peek.md)**: `Cmd-W` resets a pinned tab to its starting URL, and hovering a pin shows recent notifications or RSS entries.
- **[Minis](docs/features/minis.md)**: Links from other apps (and Force-Clicked links) open in a small modal window attached to the caller.
- **[Miller columns & Back-to-parent](docs/features/miller-columns.md)**: Side-by-side history/child-tab columns, plus closing link-opened tabs when going Back past their first page.
- **[Live Text](docs/features/live-text.md)**: Select text and click links, phone numbers, and addresses directly inside images via macOS Vision OCR.
- **[Download shelf](docs/features/download-shelf.md)**: Chrome's old bottom download bar.
- **[Userscripts](docs/features/userscripts.md)**: Bundled, patched [FireMonkey](https://github.com/erosman/firemonkey) that loads scripts read-only from a local folder.
- **[Global shortcuts](docs/features/global-shortcuts.md)**: System-wide hotkeys to focus the address bar or copy the current URL.

New profiles also start with blank new tabs, DuckDuckGo, full URLs, no telemetry or address-bar search suggestions, and uBlock Origin preinstalled. All of these can be changed in Settings or `about:addons`.

## Installing (Homebrew)

```sh
brew tap silverezhik/firehogs https://github.com/silverezhik/firehogs
brew trust silverezhik/firehogs
brew install --cask silverezhik/firehogs/firehogs
```

## Building

Requires macOS, Node 24+, and Xcode command-line tools.

```sh
npm ci
npm run download    # fetch pinned Firefox source into engine/
npm run bootstrap   # install Mozilla toolchain dependencies (once)
npm run import      # fetch add-ons and apply patches
npm run build       # compile
npm start           # run unpackaged dev build
```

Package `dist/Firehogs.dmg` and install locally signed `/Applications/Firehogs.app`:

```sh
npm run signing-identity   # local self-signed cert (once per machine)
npm run package
npm run install-app
```

See [docs/architecture.md](docs/architecture.md) for layout, tests, and Firefox updates, and [docs/signing.md](docs/signing.md) for signing and releases.

## License

[MPL 2.0](LICENSE).
