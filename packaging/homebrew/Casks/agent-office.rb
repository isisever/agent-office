cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.30"
  sha256 arm:   "e30f5ce8a0e95ce51e64d80fd2c962ceae3c7fc65e38f828c06a5f55e75ade76",
         intel: "809e45b3dda59474b1a90da4f888884252cb15f1a39daa9b2e83ef245803cb8f"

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
