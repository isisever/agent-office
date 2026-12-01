cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.28"
  sha256 arm:   "ca6b2a68d4e7cf6743fb21657f35a6e40bb5ff834020b3788876d1c68674abeb",
         intel: "911d1c098b7f0a8dfeff5e9d48c897c7429f8854a17eec98f36587ff3bc16e2f"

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
