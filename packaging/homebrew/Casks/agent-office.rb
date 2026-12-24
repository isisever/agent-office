cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.41"
  sha256 arm:   "773eb6b5f216ec3e99e56aaa4cf4c2fc34e7cb1de50f4955377e49ecc2dae753",
         intel: "56f1c445c0e507873f9cac371e5e7532ea6b3644bca062bead3c55aae2bfad46"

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
