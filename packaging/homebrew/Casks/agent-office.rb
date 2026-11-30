cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.16"
  sha256 arm:   "21bbd361703952c1d02522ae591ff942d0b14eb9e0df79b0e1a33146d20f1f6c",
         intel: "3c03b8ad5ec561113e8a89db1e4ed6dfeea96dab8010f6b1e4e966db7aede5a2"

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
