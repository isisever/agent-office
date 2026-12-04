cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.6"
  sha256 arm:   "44d11d9aef4038ba1e885909b3b0fda60ebc1a6e3003b2dea2eccdd0cebb891b",
         intel: "66ab3403fc333a16585e43664282a2ca955f6e61f943b9e81b0fd5e968bd0c4c"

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
