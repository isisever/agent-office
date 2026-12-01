cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.24"
  sha256 arm:   "338705015a9d0b8e7e9a6c1ce7454f7d0218b8bdf8129380db9f11a06f4fb092",
         intel: "cbdb93c046b674fc737c3b19a72cd44a0e73f8302eae0a7abbd9c5536a1bf7b5"

  url "https://github.com/isisever/agent-office/releases/download/v#{version}/AgentOffice-#{version}-#{arch}.dmg"
  name "Agent Office"
  desc "Pixel-art office for Claude Code agents, with a terminal per project"
  homepage "https://github.com/isisever/agent-office"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: :monterey

  app "Agent Office.app"

  zap trash: [
    "~/.claude/agent-office",
    "~/Library/Application Support/Agent Office",
    "~/Library/Preferences/io.github.isisever.agentoffice.plist",
    "~/Library/Saved Application State/io.github.isisever.agentoffice.savedState",
  ]

  caveats <<~EOS
    Agent Office runs the Claude Code CLI; install it first if needed:
      https://code.claude.com

  EOS
end
