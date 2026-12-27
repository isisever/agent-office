cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.44"
  sha256 arm:   "219e33cbb35d35beeeefe1b7a5242a5ed444e5489f22024cd0ca367d0201f96f",
         intel: "0e7e6782feb02c027b18ff9ec85fb0f35a3a1b4ded798922f34fed472ab35ac1"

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
