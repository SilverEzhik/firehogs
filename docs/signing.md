# Signing & Releases

## Local Dev Builds

`npm run package` (`tools/package.sh`) signs `Firehogs.app` with a self-signed `Firehogs Local Signing` cert and developer entitlements so macOS keeps TCC permissions across rebuilds, then writes `dist/Firehogs.dmg`.

```sh
npm run signing-identity   # once per build machine
npm run package
npm run install-app
```

## Release Signing Files

`npm run release` (`tools/release.sh`) reads from `~/.config/firehogs/`.

### `~/.config/firehogs/firehogs-signing.keychain-db`

Required. Holds your **Developer ID Application** certificate + private key and a `notarytool` profile named `firehogs-notary` (using your Team ID and an Apple ID App-Specific Password):

```sh
kc=~/.config/firehogs/firehogs-signing.keychain-db
mkdir -p ~/.config/firehogs
security create-keychain "$kc"
chmod 600 "$kc"
security import devid.key -k "$kc" -T /usr/bin/codesign
security import developerID_application.cer -k "$kc"
xcrun notarytool store-credentials firehogs-notary --keychain "$kc" --apple-id "$APPLE_ID" --team-id "$TEAM_ID"
security set-keychain-settings -lut 120 "$kc"
security lock-keychain "$kc"
```

### `~/.config/firehogs/Firehogs.provisionprofile`

Optional. A Developer ID provisioning profile for `jp.ezhik.firehogs` with Apple's `com.apple.developer.web-browser.public-key-credential` entitlement, for macOS passkeys. Without it, `npm run release` signs without restricted entitlements and still notarizes.

## Cutting a Release

`npm run release` picks the version automatically from Firefox's version and existing tags (`162.0.2`, then `162.0.2-1`, `-2`, etc.). Requires a clean branch, `gh auth login`, and the signing keychain.

```sh
npm run release
```
