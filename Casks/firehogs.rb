cask "firehogs" do
  version "162.0.2"
  sha256 "c26f6201840fd0bc83dec7a31481c5d46a429132e5bdb98e9f0461c4a9e4c1d7"

  url "https://github.com/silverezhik/firehogs/releases/download/v#{version}/Firehogs.dmg"
  name "Firehogs"
  desc "macOS Firefox fork with shared tabs, minis, Miller columns, and Live Text"
  homepage "https://github.com/silverezhik/firehogs"

  auto_updates false
  depends_on arch: :arm64

  app "Firehogs.app"

  zap trash: [
    "~/Library/Application Support/Firehogs",
    "~/Library/Caches/Firehogs",
    "~/Library/Caches/Mozilla/updates/Applications/Firehogs",
    "~/Library/Preferences/jp.ezhik.firehogs.plist",
    "~/Library/Saved Application State/jp.ezhik.firehogs.savedState",
  ]
end
