cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.43"
  sha256 arm:   "46c993e59291c01a03d0a5f99d447fe2bdffdbe0043ca2697615770fb55919bb",
         intel: "8fdc039a3e7b2aa8f51d03b40e445c7d7b03bdfd192a0b0f8c479e5c3d3d125a"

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
