cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.12"
  sha256 arm:   "42e554ccdbc29a9e2bd1e33e43f6e95860abefa3a8fd60941d6c85d9efd7421a",
         intel: "cdf6ed5aa5953290ebf3c029183fa9047c78b718846ab84b0b776e36e7ac73a4"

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
