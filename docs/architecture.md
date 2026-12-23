# Hacking on Firehogs

Firehogs uses [Surfer](https://github.com/zen-browser/surfer) to manage a pinned Firefox tree in `engine/` (gitignored; version in `surfer.json`).

## Layout

- `src/hedgehog/<feature>/`: Firehogs modules, listed in `src/hedgehog/moz.build` and wired into Firefox by `src/browser/base/moz-build.patch`. Feature notes are in [docs/features/](features/).
- `src/**/*.patch`: one patch per modified upstream Firefox file. Non-patch files under `src/` replace the upstream file at the same path.
- `tools/addons.sh`: fetches pinned FireMonkey (`8da260de`) and latest uBlock Origin into `engine/` during `npm run import`.
- `Casks/firehogs.rb`: in-repo Homebrew cask, updated by `npm run release` (`tools/release.sh`).

In unpackaged dev builds (`npm start`), Surfer symlinks `src/` into `engine/`, and `generate_info_plist-py.patch` sets `MOZ_DEVELOPER_REPO_PATH` to the repo root so content processes can load files outside `engine/`. Packaged builds read from `omni.ja`.

## Tests

```sh
npm test            # Node unit tests (tests/*.test.mjs)
npm run proptest    # Property tests (tests/proptest/*.prop.test.mjs)
npm run lint        # eslint, stylelint, ruff, ruff-format on hedgehog/

cd engine
./mach test hedgehog/tests/browser
./mach marionette-test hedgehog/tests/marionette
```

## Updating Firefox

1. `npm run sync`: downloads the new Firefox release; revert extra fields Surfer writes into `surfer.json` beyond the version bump.
2. `npm run import`: fetches add-ons and applies patches.
3. Fix any rejected hunks inside `engine/`, then export updated patches back to `src/` with `npm run export -- <path-inside-engine>`.
4. Rebuild and run the tests.

## Signing & Releases

See [docs/signing.md](signing.md).
