cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.18"
  sha256 arm:   "19d8d18236a5b0e5ed0de412871ab6984243158be5093ada0e211672042ee32f",
         intel: "b15246e4ee6ddc3aee02d7b3ba7ab3e56e74f6df9c50ab316ce0e32957abb3a9"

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
