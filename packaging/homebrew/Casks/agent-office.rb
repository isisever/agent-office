cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.1.10"
  sha256 arm:   "03b176478b53983493259386545c5abb32bc2885072f6f1cf4eb5d01e7383ca0",
         intel: "2edabfeeeaae3bd7991af47ff465d3a5a8c41f3f3a8d728286da0d6ac8b3a40c"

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
