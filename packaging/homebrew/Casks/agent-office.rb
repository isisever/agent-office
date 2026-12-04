cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.7"
  sha256 arm:   "01a5129db8850b3f85711bf52fae1b9050e9cb0dcb2b58f2b7f7ec6061774d8f",
         intel: "00b79d888c65c2726e1c4fd41b31782c97fd54ad28ddcd44621c33b0b8bd4293"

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
