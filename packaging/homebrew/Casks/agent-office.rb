cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.34"
  sha256 arm:   "41219fcfb80f7d43de89bfce430285ebd1bf30b65fa7f725edb41a3edf6fa747",
         intel: "9ee694d681cee98d9c073f3a5feb5be2ac9594416f7f6a9dca34ce860dc02ed3"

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
