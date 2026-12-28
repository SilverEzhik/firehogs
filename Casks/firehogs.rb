cask "firehogs" do
  version "162.0.2-1"
  sha256 "c0129b80fb5dad01c270d14b414c31699f7abedfd06f20731445a84707ad48aa"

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
