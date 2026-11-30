cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.20"
  sha256 arm:   "aeacfaa86d38b59230c277b9e9dbb7ec38b28dfb0f2eeb1deb65c424408b7e73",
         intel: "5e4a2602c02c2799b4c94e893c5a0dfb91ed176a5255a6ca8589e430c786f643"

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
