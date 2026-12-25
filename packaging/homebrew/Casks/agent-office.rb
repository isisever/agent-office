cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.42"
  sha256 arm:   "1d638f69865f3e051377da9a2e0bf0c4f3f4dd13eb606563aa1898ae6dd32d63",
         intel: "75f6111688629b3b8e38eab0edde79aa93f2198fa92aba3edf62892f3ed9d4d9"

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
