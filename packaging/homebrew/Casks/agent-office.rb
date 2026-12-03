cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.1"
  sha256 arm:   "85d09f42b3b8479a3d08f82b9639f17bd7b9e5ce0a81b2850f1acc34324d7b00",
         intel: "c3653751b58588f87ba665cb3e3a15471c458156e7a9eb5961298c8cb3880fd5"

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
