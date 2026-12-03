cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.5"
  sha256 arm:   "f4dc9ee030f584ff2f0721e6df3dba1a8cf8933e9b71bd01ba743d123e0523b0",
         intel: "da4d64c29a0b500c46a6a55c613e4d9fe8c761d0fa638991cb6dcf4132316075"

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
