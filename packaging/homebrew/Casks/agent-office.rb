cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.45"
  sha256 arm:   "05d7406f52e3565c57d78ebfcb8aaed389453d8dda99678313c16d2a0f78d36b",
         intel: "458acdaff421e0ccb2cd1d0a668f8669c87c86eeca8c1617c1e6d8f2d9881399"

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
