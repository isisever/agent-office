cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.13"
  sha256 arm:   "aa4fb6a2e3cb9715496e583b9b30868940877dab1b3f1897b650661e240f1974",
         intel: "aa3fe116d4acf072c7aaf7cbf3542d14918f1bb0f8f36a6dc738411bc4ac2f0a"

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
