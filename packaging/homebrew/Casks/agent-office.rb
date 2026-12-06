cask "agent-office" do
  arch arm: "arm64", intel: "x64"

  version "1.2.14"
  sha256 arm:   "926f6188f5a423de807ca6cbcdf77e17f97fcb67a3f43d2f5fd1574c07b5a983",
         intel: "cc00179a0c0be87c7a7fa338496ed0232a5a1ec43893fcd1ebee0553a76422db"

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
