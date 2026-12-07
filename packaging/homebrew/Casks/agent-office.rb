cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.16"
  sha256 arm:   "604df4d5cae3c3ae4c7b5bab062ddc3ff418d5b9dcc9bf963b79e53f852136e5",
         intel: "b9b0138a2b2186f84b78c0497b5710091b6ad377a2c2c016fdab1ef01a994ca6"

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
