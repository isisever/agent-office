cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.31"
  sha256 arm:   "5c5cdbb079deb1ad28acb8fb53af20533522853e7f33c8230c0f2043f22d25a3",
         intel: "ac44768724a4032fb0fc8fdf1bd74ccd1f9760497d8088e44fc8c1c6a067adad"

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
