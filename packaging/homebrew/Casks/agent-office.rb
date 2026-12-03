cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.3"
  sha256 arm:   "b8f9c97b377c8ff25f34fb59faf72b6848b695ebf59e92cd62e8e9aba29aa2ac",
         intel: "173fd93b6f9184b1ccc72454aad24033a293a7cb4000a53b9f905e7d454f075b"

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
