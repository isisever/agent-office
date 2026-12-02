cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.33"
  sha256 arm:   "c21a530e5533e2ff62994b6a8b49213be7b3c5d4d0521116537aeb699c09814a",
         intel: "ee8bf2f946d11eab44c3fcc60acdd509cc1ac8d0c1fc0b2cb37fe5d64af7a3b7"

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
