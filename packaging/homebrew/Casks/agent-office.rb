cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.19"
  sha256 arm:   "a34e76c0a170fb2f65e8acddcdbbc5faa84ea2fc0a4683cfd9338992de6faf3c",
         intel: "b962be58680d1ddfff95e53e7d04a7b5ad3e6ecd26348f37c02659a864789b54"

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
