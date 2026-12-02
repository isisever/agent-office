import SwiftUI

/// Round avatar of a team member: the cached photo when there is one, else a coloured mascot disc with the initial.
struct TeamAvatarView: View {
  @ObservedObject var link: WorkletModel
  let member: TeamMember
  var size: CGFloat = 44

  private var tint: Color {
    var h = 0
    for u in member.id.unicodeScalars { h = (h &* 31 &+ Int(u.value)) & 0xffff }
    return Color(hue: Double(h % 360) / 360, saturation: 0.45, brightness: 0.75)
  }

  var body: some View {
    Group {
      if case .photo(let hash) = member.avatar, let data = link.avatars[hash], let img = UIImage(data: data) {
        Image(uiImage: img).resizable().scaledToFill()
      } else {
        ZStack {
          Circle().fill(tint)
          Text(String(member.name.prefix(1)).uppercased()).font(.system(size: size * 0.42, weight: .semibold)).foregroundColor(.white)
        }
      }
    }
    .frame(width: size, height: size).clipShape(Circle())
    .task(id: member.avatar) { if case .photo(let hash) = member.avatar { link.requestAvatar(hash) } }
    .accessibilityHidden(true)
  }
}

struct TeamView: View {
  @ObservedObject var link: WorkletModel
  // Demo/screenshot hook: launch with `-uiTeamChat YES` to open the first member's chat.
  @State private var openId: String? = UserDefaults.standard.bool(forKey: "uiTeamChat") ? "s-a1b2c3" : nil

  var body: some View {
    NavigationStack {
      ScrollView {
        LazyVStack(spacing: 6) {
          if !link.isOnline { OfflineBanner(text: "Offline. Messages can't be sent right now.").padding(.bottom, Space.s) }
          if link.team.isEmpty {
            EmptyState(icon: "person.2", title: "No team members", detail: "Turn on Team on your Mac and add members to chat with them here.")
          }
          ForEach(link.team) { member in
            NavigationLink(tag: member.id, selection: $openId) {
              SessionView(link: link, projectId: member.sessionId, sid: nil, title: member.name, teamMember: member)
            } label: { row(member) }.buttonStyle(.plain)
          }
        }
        .padding(.horizontal, Space.l).padding(.top, Space.s)
      }
      .background(Theme.background)
      .navigationTitle("Team")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .navigationBarTrailing) { ConnectionBadge(state: link.state) } }
      .refreshable { link.requestTeam() }
      .onAppear { link.requestTeam() }
    }
  }

  private func row(_ m: TeamMember) -> some View {
    HStack(spacing: Space.m) {
      TeamAvatarView(link: link, member: m)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(m.name).font(.headline).foregroundColor(Theme.text).lineLimit(1)
          if m.running { Circle().fill(Theme.accent).frame(width: 7, height: 7) }
        }
        if !m.role.isEmpty { Text(m.role).font(.caption).foregroundColor(Theme.muted).lineLimit(1) }
        if !m.preview.isEmpty {
          Group { if m.previewMine { Text("You: \(m.preview)") } else { Text(m.preview) } }.font(.footnote).foregroundColor(Theme.muted).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
      Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundColor(Theme.muted)
    }
    .padding(Space.m).background(Theme.card, in: RoundedRectangle(cornerRadius: 14)).overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.stroke))
    .accessibilityElement(children: .combine)
  }
}
