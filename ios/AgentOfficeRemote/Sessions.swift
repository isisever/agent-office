import SwiftUI

// MARK: - Project screen

struct ProjectView: View {
  @ObservedObject var link: WorkletModel
  let projectId: String
  // Demo/screenshot hook: launch with `-uiSession YES` to open the first running session.
  @State private var showFirst = UserDefaults.standard.bool(forKey: "uiSession")
  @State private var showNew = UserDefaults.standard.bool(forKey: "uiMemberPicker")   // demo/screenshot hook: open the New message screen with the "Who?" picker expanded

  private var project: Project? { link.projects.first { $0.id == projectId } }
  private var detail: ProjectDetail { link.details[projectId] ?? ProjectDetail() }
  private var running: [ProjectSession] { detail.sessions.filter { $0.running } }
  /// Worker-only rows (no transcript) stay out of the list unless a worker is still running; their ended workers live under "Closed sessions".
  private var recent: [ProjectSession] { detail.sessions.filter { !$0.running && !$0.sleeping && !$0.closed && ($0.workerList.contains { $0.state == "running" } || ($0.canOpen && !$0.today)) } }
  private var inactive: [ProjectSession] { detail.sessions.filter { $0.sleeping && !$0.running && !$0.closed } }
  @State private var showRecent = true
  @State private var showTeam = true
  @State private var showInactive = false
  @State private var showAllClosed = false   // "+N more" shows every ended worker the Mac sent
  @State private var showClosed = UserDefaults.standard.bool(forKey: "uiClosed")   // demo/screenshot hook: expand and scroll to Closed sessions
  @State private var stopAllAsk = UserDefaults.standard.bool(forKey: "uiStopAll")   // demo/screenshot hook: show the Stop all confirmation
  @State private var closeTarget: ProjectSession?
  @State private var stopTarget: ProjectSession?   // set by swipe / context menu; feeds the single confirmation dialog

  private var stopConfirmShown: Binding<Bool> { Binding(get: { stopTarget != nil }, set: { if !$0 { stopTarget = nil } }) }
  private var closeConfirmShown: Binding<Bool> { Binding(get: { closeTarget != nil }, set: { if !$0 { closeTarget = nil } }) }

  var body: some View {
    ScrollViewReader { proxy in
    ScrollView {
      VStack(alignment: .leading, spacing: Space.m) {
        if !link.isOnline { OfflineBanner(text: "Offline. Showing the last known state.") }
        header
        if link.macOutdated {
          EmptyState(icon: "arrow.down.circle", title: "Update Agent Office on your Mac",
                     detail: "Projects can't be opened from your phone until you do.")
        } else {
        ForEach(link.asksFor(projectId)) { AskCard(link: link, ask: $0) }
        NavigationLink {
          SessionView(link: link, projectId: projectId, sid: nil, title: project?.name ?? "", startsNew: true)
        } label: {
          HStack(spacing: Space.m) {
            Image(systemName: "square.and.pencil").font(.headline).foregroundColor(Theme.accent)
              .frame(width: 38, height: 38)
              .background(Theme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
              Text("New message to this project").font(.headline).foregroundColor(Theme.text)
              Text("Sent to the main session on your Mac.").font(.footnote).foregroundColor(Theme.muted)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted)
          }
          .card()
        }
        .buttonStyle(.plain)
        if link.newSessionSupported {
          Button { link.newSession(projectId) } label: {
            HStack(spacing: Space.m) {
              Image(systemName: "plus.square.on.square").font(.headline).foregroundColor(Theme.accent)
                .frame(width: 38, height: 38)
                .background(Theme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
              VStack(alignment: .leading, spacing: 2) {
                Text("New session").font(.headline).foregroundColor(Theme.text)
                Text(link.newSessionIssue[projectId] == nil ? "Opens an empty session on your Mac." : "Couldn't open a new session.").font(.footnote).foregroundColor(link.newSessionIssue[projectId] == nil ? Theme.muted : Theme.danger)
              }
              Spacer(minLength: 0)
              if link.busy.contains("new-session:" + projectId) { ProgressView() }
            }
            .card()
          }
          .buttonStyle(.plain)
          .disabled(link.busy.contains("new-session:" + projectId))
        }
        teamSection
        if !detail.loaded {
          if detail.failed || !link.isOnline {
            EmptyState(icon: "exclamationmark.triangle", title: "Couldn't load sessions", detail: "Pull down to try again.")
          } else {
            Skeleton(height: 60); Skeleton(height: 60)
          }
        } else if detail.sessions.isEmpty {
          EmptyState(icon: "tray", title: "No sessions yet", detail: "Send a message to start one.")
        } else {
          if !running.isEmpty { sectionTitle("Running now"); ForEach(running) { row($0) } }
          if !recent.isEmpty || !inactive.isEmpty { recentHeader; if showRecent { ForEach(recent) { row($0) } } }
          if !inactive.isEmpty { inactiveGroup }
          if detail.closedTotal > 0 { closedGroup }
          Color.clear.frame(height: 1).id("closedEnd")
        }
        }
      }
      .padding(.horizontal, Space.l).padding(.bottom, Space.xl)
    }
    .onAppear { if UserDefaults.standard.bool(forKey: "uiClosed") { DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { withAnimation { proxy.scrollTo("closedEnd", anchor: .bottom) } } } }
    }
    .dismissKeyboardOnTapOutside()
    .background(Theme.background)
    .refreshable { link.requestMembers(projectId); await link.refreshProject(projectId) }
    .onAppear { link.requestMembers(projectId); if UserDefaults.standard.bool(forKey: "uiStopRow") { stopTarget = running.first } }   // demo/screenshot hook
    .onChange(of: link.isOnline) { on in if on { link.requestMembers(projectId) } }
    .confirmationDialog(running.count == 1 ? NSLocalizedString("Stop 1 running session?", comment: "") : String(format: NSLocalizedString("Stop %lld running sessions?", comment: ""), running.count), isPresented: $stopAllAsk, titleVisibility: .visible) {
      Button("Stop all", role: .destructive) { link.stopAll(projectId) }
      Button("Cancel", role: .cancel) {}
    }
    .confirmationDialog("Stop this session?", isPresented: stopConfirmShown, titleVisibility: .visible, presenting: stopTarget) { s in
      Button("Stop", role: .destructive) { link.stopTask(projectId, s.id) }
      Button("Cancel", role: .cancel) {}
    } message: { s in Text(s.title.isEmpty ? String(localized: "Untitled session") : s.title) }
    .confirmationDialog("Close this session?", isPresented: closeConfirmShown, titleVisibility: .visible, presenting: closeTarget) { s in
      Button("Close session", role: .destructive) { link.closeSession(projectId, s.id) }
      Button("Cancel", role: .cancel) {}
    } message: { s in Text(s.title.isEmpty ? String(localized: "Untitled session") : s.title) }
    .navigationTitle(project?.name ?? "")
    .navigationBarTitleDisplayMode(.inline)
    .navigationDestination(isPresented: $showNew) {
      SessionView(link: link, projectId: projectId, sid: nil, title: project?.name ?? "", startsNew: true)
    }
    .navigationDestination(isPresented: $showFirst) {
      if let s = running.first ?? detail.sessions.first(where: { !$0.sleeping && $0.canOpen }) { SessionView(link: link, projectId: projectId, sid: s.main ? nil : s.id, title: s.title) }
    }
    .onAppear { showClosed = UserDefaults.standard.bool(forKey: "closedOpen." + projectId) || UserDefaults.standard.bool(forKey: "uiClosed") }
    .onAppear {
      // Every session group remembers its collapsed state per project; Recent is open and Inactive/Closed are collapsed by default.
      showRecent = UserDefaults.standard.object(forKey: "recentOpen." + projectId) == nil ? true : UserDefaults.standard.bool(forKey: "recentOpen." + projectId)
      showInactive = UserDefaults.standard.bool(forKey: "inactiveOpen." + projectId)
    }
    .onChange(of: showRecent) { UserDefaults.standard.set($0, forKey: "recentOpen." + projectId) }
    .onChange(of: showInactive) { UserDefaults.standard.set($0, forKey: "inactiveOpen." + projectId) }
    .onChange(of: showClosed) { UserDefaults.standard.set($0, forKey: "closedOpen." + projectId) }
    .onAppear { link.requestProject(projectId) }
    .onAppear { link.projectVisible(projectId, true) }
    .onDisappear { link.projectVisible(projectId, false) }
  }

  private var header: some View {
    HStack {
      if let p = project {
        StatusPill(status: p.status)
        Text(p.status == "working" ? (p.tool ?? "") : "").font(.footnote).foregroundColor(Theme.muted).lineLimit(1)
      }
      Spacer()
      if link.stopSupported && !running.isEmpty {
        Button(role: .destructive) { stopAllAsk = true } label: { Label("Stop all", systemImage: "stop.circle") }
          .font(.footnote.weight(.semibold)).buttonStyle(.bordered).tint(Theme.danger)
      }
      ConnectionBadge(state: link.state)
    }
  }

  /// "Recent" header: tap to collapse or expand the list, chevron like the other groups.
  private var recentHeader: some View {
    Button { withAnimation(.easeInOut(duration: 0.2)) { showRecent.toggle() } } label: {
      HStack {
        Text("Recent").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted).textCase(.uppercase)
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted).rotationEffect(.degrees(showRecent ? 90 : 0))
      }.padding(.top, Space.s).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityValue(showRecent ? Text("Expanded") : Text("Collapsed"))
  }

  private var team: [MemberRow] { link.membersSupported ? (link.members[projectId] ?? []) : [] }

  /// The project's team members (cap 'members'): one compact row each; tapping opens New message with that member in "Who?". Hidden without members.
  @ViewBuilder private var teamSection: some View {
    if !team.isEmpty {
      Button { withAnimation(.easeInOut(duration: 0.2)) { showTeam.toggle() } } label: {
        HStack(spacing: Space.s) {
          Text("Team").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted).textCase(.uppercase)
          Spacer(minLength: 0)
          Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundColor(Theme.muted).rotationEffect(.degrees(showTeam ? 90 : 0))
        }.padding(.top, Space.s).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(showTeam ? Text("Expanded") : Text("Collapsed"))
      if showTeam {
        VStack(spacing: 0) {
          ForEach(Array(team.enumerated()), id: \.element.id) { i, m in
            if i > 0 { Divider().padding(.leading, 56) }
            NavigationLink {
              SessionView(link: link, projectId: projectId, sid: nil, title: project?.name ?? "", initialMember: m.id, startsNew: true)
            } label: { memberRow(m) }
            .buttonStyle(.plain)
          }
        }
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).stroke(Theme.stroke, lineWidth: 1))
      }
    }
  }

  private func memberRow(_ m: MemberRow) -> some View {
    HStack(spacing: Space.m) {
      Text(String(m.name.prefix(1)).uppercased()).font(.subheadline.weight(.semibold)).foregroundColor(Theme.accent)
        .frame(width: 32, height: 32).background(Theme.accent.opacity(0.14), in: Circle()).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 1) {
        Text(m.name).font(.subheadline.weight(.medium)).foregroundColor(Theme.text).lineLimit(1)
        if !m.role.isEmpty { Text(m.role).font(.caption).foregroundColor(Theme.muted).lineLimit(1) }
      }
      Spacer(minLength: 0)
      if let busy = m.busy {
        HStack(spacing: 5) {
          Circle().fill(busy ? Theme.working : Theme.idle.opacity(0.5)).frame(width: 7, height: 7)
          Text(busy ? "Working" : "Idle").font(.caption).foregroundColor(busy ? Theme.working : Theme.muted)
        }
      }
      Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted).accessibilityHidden(true)
    }
    .padding(.horizontal, 12).padding(.vertical, 9).contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  private func sectionTitle(_ key: LocalizedStringKey) -> some View {
    Text(key).font(.footnote.weight(.semibold)).foregroundColor(Theme.muted).textCase(.uppercase).padding(.top, Space.s)
  }

  /// One collapsed row ("2 inactive sessions"); tapping it lists the sleeping sessions, tapping again collapses.
  @ViewBuilder private var inactiveGroup: some View {
    Button { withAnimation(.easeInOut(duration: 0.2)) { showInactive.toggle() } } label: {
      HStack(spacing: Space.m) {
        Image(systemName: "moon.zzz").font(.subheadline).foregroundColor(Theme.muted)
        Text(inactive.count == 1 ? "1 inactive session" : "\(inactive.count) inactive sessions").font(.subheadline.weight(.medium)).foregroundColor(Theme.text)
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted)
          .rotationEffect(.degrees(showInactive ? 90 : 0))
      }
      .card()
    }
    .buttonStyle(.plain)
    .accessibilityValue(showInactive ? Text("Expanded") : Text("Collapsed"))
    if showInactive { ForEach(inactive) { row($0) } }
  }

  /// One collapsed header "Closed sessions and finished workers (N)", N counting both; collapsed by default, state remembered per project.
  @ViewBuilder private var closedGroup: some View {
    Button { withAnimation(.easeInOut(duration: 0.2)) { showClosed.toggle() } } label: {
      HStack(spacing: Space.m) {
        Image(systemName: "checkmark.circle").font(.subheadline).foregroundColor(Theme.muted)
        Text("Closed sessions and finished workers (\(detail.closedTotal))").font(.subheadline.weight(.medium)).foregroundColor(Theme.text)
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted)
          .rotationEffect(.degrees(showClosed ? 90 : 0))
      }
      .card()
    }
    .buttonStyle(.plain)
    .accessibilityValue(showClosed ? Text("Expanded") : Text("Collapsed"))
    if showClosed {
      ForEach(detail.closedSessions) { s in
        if s.canOpen {
          NavigationLink { SessionView(link: link, projectId: projectId, sid: s.main ? nil : s.id, title: s.title) } label: { rowLabel(s) }.buttonStyle(.plain)
        } else { rowLabel(s) }
      }
      let workers = detail.closedWorkers
      ForEach(showAllClosed ? workers : Array(workers.prefix(Self.closedWorkerPreview))) { w in
        if w.canOpen {
          NavigationLink { SessionView(link: link, projectId: projectId, sid: link.agentSupported ? (w.agentSid ?? (w.main ? nil : w.sid)) : (w.main ? nil : w.sid), title: w.label) } label: { closedWorkerLabel(w, chevron: true) }.buttonStyle(.plain)
        } else { closedWorkerLabel(w, chevron: false) }
      }
      if !showAllClosed && workers.count > Self.closedWorkerPreview {
        Button { withAnimation { showAllClosed = true } } label: {
          Text("+\(workers.count - Self.closedWorkerPreview) more").font(.caption).foregroundColor(Theme.accent).padding(.leading, Space.l + Space.m)
        }.buttonStyle(.plain)
      }
      let unsent = detail.closedTotal - workers.count - detail.closedSessions.count
      if unsent > 0 {
        Text("+\(unsent) older not sent to the phone").font(.caption).foregroundColor(Theme.muted).padding(.leading, Space.l + Space.m)
      }
    }
  }

  static let closedWorkerPreview = 10

  private func closedWorkerLabel(_ w: ClosedWorker, chevron: Bool) -> some View {
    HStack(spacing: Space.s) {
      Image(systemName: w.failed ? "xmark.circle.fill" : "checkmark.circle.fill").font(.caption).foregroundColor(w.failed ? Theme.danger : Theme.idle.opacity(0.7))
      Text(w.label).font(.caption.weight(.medium)).foregroundColor(Theme.text).lineLimit(2).multilineTextAlignment(.leading)
      Spacer(minLength: 0)
      Text(relativeTime(w.date)).font(.caption2).foregroundColor(Theme.muted)
      if chevron { Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundColor(Theme.muted) }
    }.padding(.leading, Space.l + Space.m).contentShape(Rectangle())
  }

  @ViewBuilder private func row(_ s: ProjectSession) -> some View {
    if s.canOpen {
      NavigationLink {
        SessionView(link: link, projectId: projectId, sid: s.main ? nil : s.id, title: s.title)
      } label: { rowLabel(s) }
      .buttonStyle(.plain)
      .contextMenu { closeMenu(s) }
      .modifier(SwipeStop(enabled: s.running && link.stopSupported) { stopTarget = s })
    } else {
      rowLabel(s).contextMenu { closeMenu(s) }
        .modifier(SwipeStop(enabled: s.running && link.stopSupported) { stopTarget = s })
    }
    ForEach(s.workerList.filter { $0.state == "running" }) { w in
      HStack(spacing: Space.s) {
        Circle().fill(Theme.working).frame(width: 7, height: 7)
        Text(w.label).font(.caption.weight(.medium)).foregroundColor(Theme.text).lineLimit(2).multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        Text("Running").font(.caption2).foregroundColor(Theme.working)
      }.padding(.leading, Space.l + Space.m)
    }
  }

  /// Close is offered for non-running, non-closed sessions only when the Mac advertised cap sess-close-op; it always asks first.
  @ViewBuilder private func closeMenu(_ s: ProjectSession) -> some View {
    if s.running && link.stopSupported {
      Button(role: .destructive) { stopTarget = s } label: { Label("Stop", systemImage: "stop.circle") }
    }
    if link.closeSupported && !s.running && !s.closed {
      Button(role: .destructive) { closeTarget = s } label: { Label("Close session", systemImage: "xmark.circle") }
    }
  }

  @AppStorage(LastOpened.projectKey) private var lastProject = ""
  @AppStorage(LastOpened.sessionKey) private var lastSession = ""
  private func isCurrent(_ s: ProjectSession) -> Bool { lastProject == projectId && lastSession == (s.main ? "main" : s.id) }
  private func rowLabel(_ s: ProjectSession) -> some View {
      HStack(spacing: Space.m) {
        if s.sleeping { Image(systemName: "moon.zzz").font(.caption).foregroundColor(Theme.muted).frame(width: 9) }
        else { Circle().fill(s.running ? Theme.working : Theme.idle.opacity(0.5)).frame(width: 9, height: 9) }
        VStack(alignment: .leading, spacing: 3) {
          Text(s.title.isEmpty ? String(localized: "Untitled session") : s.title)
            .font(.subheadline.weight(isCurrent(s) ? .bold : .medium)).foregroundColor(Theme.text).lineLimit(2).multilineTextAlignment(.leading)
          if !s.staff.isEmpty {
            Label(s.role.isEmpty ? s.staff : "\(s.staff) · \(s.role)", systemImage: "person.fill").font(.caption).foregroundColor(Theme.muted).lineLimit(1)
          }
          HStack(spacing: 6) {
            Text(s.running ? String(localized: "Running") : relativeTime(s.date)).font(.caption).foregroundColor(s.running ? Theme.working : Theme.muted)
            if isCurrent(s) { Text("· Last opened").font(.caption.weight(.semibold)).foregroundColor(Theme.accent) }
          }
        }
        Spacer(minLength: 0)
        if s.canOpen { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(Theme.muted) }
      }
      .card(active: isCurrent(s))
      .padding(.leading, Space.m)   // sessions read as children of their project
  }
}

// MARK: - Approval card

struct AskCard: View {
  @ObservedObject var link: WorkletModel
  let ask: Ask
  @State private var reply = ""
  @State private var picks: [Int: Set<Int>] = [:]   // question index -> chosen option indexes
  @State private var others: [Int: String] = [:]    // question index -> typed "Other" answer

  private func answered(_ q: AskQuestion) -> Bool {
    !(picks[q.index] ?? []).isEmpty || !(others[q.index] ?? "").trimmingCharacters(in: .whitespaces).isEmpty
  }
  private func toggle(_ q: AskQuestion, _ c: AskChoice) {
    var set = picks[q.index] ?? []
    if q.multi { if set.contains(c.index) { set.remove(c.index) } else { set.insert(c.index) } } else { set = set.contains(c.index) ? [] : [c.index] }
    picks[q.index] = set
  }
  private func submit() {
    let list: [[String: Any]] = ask.questions.map { q in
      ["q": q.index, "picks": (picks[q.index] ?? []).sorted(), "other": (others[q.index] ?? "").trimmingCharacters(in: .whitespaces)]
    }
    link.answer(ask, ["answers": list])
    UINotificationFeedbackGenerator().notificationOccurred(.success)
  }

  @ViewBuilder private func questionView(_ q: AskQuestion) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if !q.header.isEmpty { Text(q.header).font(.caption.weight(.semibold)).foregroundColor(Theme.approval) }
      Text(q.text).font(.subheadline.weight(.semibold)).foregroundColor(Theme.text)
      ForEach(q.choices, id: \.index) { c in
        let on = (picks[q.index] ?? []).contains(c.index)
        Button { toggle(q, c) } label: {
          HStack(alignment: .top, spacing: Space.s) {
            Image(systemName: q.multi ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle")).foregroundColor(on ? Theme.accent : Theme.muted)
            VStack(alignment: .leading, spacing: 2) {
              Text(c.label).foregroundColor(Theme.text).multilineTextAlignment(.leading)
              if !c.detail.isEmpty { Text(c.detail).font(.caption).foregroundColor(Theme.muted).multilineTextAlignment(.leading) }
            }
            Spacer(minLength: 0)
          }
          .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading)
          .background(Theme.background.opacity(on ? 0.9 : 0.6), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
        }.buttonStyle(.plain)
      }
      TextField(String(localized: "Other"), text: Binding(get: { others[q.index] ?? "" }, set: { others[q.index] = $0 }))
        .padding(.horizontal, Space.m).padding(.vertical, 10)
        .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
    }
  }

  private var working: Bool { link.busy.contains("answer:\(ask.id)") }
  private var title: LocalizedStringKey {
    switch ask.kind {
    case "question": return "Your agent has a question"
    case "plan": return "Approve this plan?"
    default: return "Approval needed"
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      HStack(spacing: Space.s) {
        Image(systemName: ask.kind == "question" ? "questionmark.bubble.fill" : "lock.shield.fill").foregroundColor(Theme.approval)
        Text(title).font(.headline)
        Spacer()
        if working { ProgressView().scaleEffect(0.8) }
      }
      if let place = ask.place { Text(place).font(.caption).foregroundColor(Theme.muted) }
      if ask.tool != nil || ask.detail != nil {
        VStack(alignment: .leading, spacing: 4) {
          if let tool = ask.tool { Text(tool).font(.caption.weight(.semibold)).foregroundColor(Theme.approval) }
          if let d = ask.detail { Text(d).font(.system(.footnote, design: .monospaced)).foregroundColor(Theme.text).lineLimit(6) }
        }
        .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
      }
      if ask.kind == "question" && !ask.questions.isEmpty {
        ForEach(ask.questions, id: \.index) { questionView($0) }
        Button { submit() } label: { Text("Send").frame(maxWidth: .infinity) }
          .buttonStyle(AskButton(filled: true, tint: Theme.accent))
          .disabled(!ask.questions.allSatisfy(answered))
      } else if ask.terminal && ask.kind != "permission" {
        Text(String(localized: "Answer on the Mac")).font(.subheadline).foregroundColor(Theme.muted)
      } else if !ask.options.isEmpty {
        VStack(spacing: Space.s) {
          ForEach(ask.options, id: \.key) { o in
            Button { link.answer(ask, ["option": o.key]) } label: { Text(o.label).frame(maxWidth: .infinity) }
              .buttonStyle(AskButton(filled: false, tint: Theme.accent))
          }
        }
      } else if ask.kind == "question" {
        HStack(spacing: Space.s) {
          TextField("Your answer", text: $reply)
            .padding(.horizontal, Space.m).padding(.vertical, 10)
            .background(Theme.background.opacity(0.6), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
          Button("Send") { link.answer(ask, ["text": reply]); reply = "" }
            .buttonStyle(AskButton(filled: true, tint: Theme.accent))
            .disabled(reply.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      } else {
        HStack(spacing: Space.s) {
          Button { link.answer(ask, ["decision": "deny"]); UIImpactFeedbackGenerator(style: .light).impactOccurred() } label: {
            Text("Deny").frame(maxWidth: .infinity)
          }.buttonStyle(AskButton(filled: false, tint: Theme.danger))
          if ask.allow {
            Button { link.answer(ask, ["decision": "allow"]); UINotificationFeedbackGenerator().notificationOccurred(.success) } label: {
              Text("Approve").frame(maxWidth: .infinity)
            }.buttonStyle(AskButton(filled: true, tint: Theme.working))
          }
        }
        if !ask.allow { Text(String(localized: "Approve on the Mac")).font(.footnote).foregroundColor(Theme.muted) }
      }
    }
    .disabled(working)
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Theme.approval.opacity(0.10), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.approval.opacity(0.45), lineWidth: 1))
  }
}

struct AskButton: ButtonStyle {
  let filled: Bool
  let tint: Color
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline.weight(.semibold))
      .foregroundColor(filled ? Theme.onAccent : tint)
      .padding(.vertical, 11).padding(.horizontal, Space.m)
      .background(filled ? tint : tint.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.chip + 2, style: .continuous))
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}

// MARK: - Live session

private enum SessionRow: Identifiable {
  case item(HQItem)
  case steps([HQItem])
  var id: String {
    switch self {
    case .item(let i): return i.id
    case .steps(let list): return "steps-" + (list.first?.id ?? "")
    }
  }
}

/// The session the phone opened last (project id + session id; "main" for a project's main session), kept locally so the lists can mark where the person is.
enum LastOpened {
  static let projectKey = "lastOpened.project", sessionKey = "lastOpened.session"
  static func set(project: String, sid: String?) {
    UserDefaults.standard.set(project, forKey: projectKey); UserDefaults.standard.set(sid ?? "main", forKey: sessionKey)
  }
  static func clear() { UserDefaults.standard.removeObject(forKey: projectKey); UserDefaults.standard.removeObject(forKey: sessionKey) }
}

struct SessionView: View {
  @ObservedObject var link: WorkletModel
  let projectId: String
  let sid: String?
  let title: String
  var initialMember: String? = nil   // the Team section: start with this member preselected in "Who?"
  var teamMember: TeamMember? = nil   // a team chat (project id "team:<staffId>"): the header shows the member
  var startsNew = false   // the "New message to this project" card: a send starts a new session
  @StateObject private var voice = VoiceConversation()
  @Environment(\.scenePhase) private var scenePhase
  @State private var keyboardShown = false   // layout diagnostic only
  @State private var composerRequest = ComposerRequest()
  @State private var seededMember = false   // initialMember is applied once, so a later "Me" choice sticks
  @State private var memberId: String?   // nil = "Me"; the "Who?" choice of the New message screen
  @State private var whoOpen = UserDefaults.standard.bool(forKey: "uiMemberPicker")
  @State private var sentFresh = false   // set from link.freshStarted: the first send of the "New message" screen starts the new session; later ones follow it (the main session)
  @State private var followMain = false   // a send goes to the main tab, so the reply is read from its session
  @State private var olderAnchor: String?   // the item that was first before older messages were loaded (an item key, mapped to its row afterwards: step rows change id when they merge)
  @State private var lastPrependTick = 0
  @State private var reachedEnd = false     // the first jump to the end happened with messages shown
  @State private var userScrolled = false   // the reader dragged the transcript: only then does reaching the top load older messages by itself

  private var liveSid: String? { followMain ? nil : sid }
  private var stream: Stream { link.streams[WorkletModel.streamKey(projectId, liveSid)] ?? Stream() }
  private var project: Project? { link.projects.first { $0.id == projectId } }
  private var showOlder: Bool { link.olderSupported && !stream.olderDone && !stream.items.isEmpty }

  private func requestOlder() {
    guard !stream.olderLoading else { return }
    olderAnchor = stream.items.first?.id
    link.loadOlder(projectId, sid: liveSid)
  }

  /// The row now showing an item (a run of tool steps is one row).
  private func rowId(of itemId: String) -> String? {
    rows.first { row in
      switch row {
      case .item(let i): return i.id == itemId
      case .steps(let list): return list.contains { $0.id == itemId }
      }
    }?.id
  }

  private var canStop: Bool { project?.status == "working" || project?.status == "approval" }

  /// Runs of three or more tool steps collapse into one compact line.
  private var rows: [SessionRow] {
    var out: [SessionRow] = []
    var run: [HQItem] = []
    func flush() {
      if run.count >= 3 { out.append(.steps(run)) } else { out.append(contentsOf: run.map { .item($0) }) }
      run = []
    }
    for it in stream.items { if it.kind == "tool" { run.append(it) } else { flush(); out.append(.item(it)) } }
    flush()
    return out
  }

  /// The transcript is laid out at exactly the visible width. A row that reports a wider size can then overflow (and be clipped)
  /// but can no longer widen the scroll content, which would shift every other row sideways.
  private func clampedWidth(_ w: CGFloat) -> CGFloat? {
#if DEBUG
    if UserDefaults.standard.bool(forKey: "uiNoClamp") { return nil }
#endif
    return w
  }

  var body: some View {
    GeometryReader { geo in
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(spacing: 6) {
          if !link.isOnline { OfflineBanner(text: "Offline. Messages can't be sent right now.").padding(.bottom, Space.s) }
          if showOlder {
            Button { requestOlder() } label: {
              HStack(spacing: 6) {
                if stream.olderLoading { ProgressView().controlSize(.small) }
                Text("Load older messages").font(.footnote.weight(.medium))
              }
              .frame(maxWidth: .infinity).padding(.vertical, Space.s)
            }
            .buttonStyle(.plain).foregroundColor(Theme.accent).disabled(stream.olderLoading)
            .onAppear { if reachedEnd && userScrolled { requestOlder() } }
          }
          if stream.items.isEmpty {
            if let m = teamMember, stream.received || stream.ended != nil || link.isDemo {   // a member with no history: nothing to wait for, a send starts the line
              VStack(spacing: Space.m) {
                TeamAvatarView(link: link, member: m, size: 84)
                Text("Start a conversation with \(m.name)").font(.headline).multilineTextAlignment(.center)
                if !m.role.isEmpty { Text(m.role).font(.subheadline).foregroundColor(Theme.muted) }
              }.frame(maxWidth: .infinity).padding(.top, Space.xl)
            } else if stream.ended != nil && link.isOnline {
              StartingRow(text: stream.ended == "no-session" ? "Waiting for this session to start." : "Reconnecting to the session.")
            } else if stream.received {
              EmptyState(icon: "bubble.left.and.bubble.right", title: "Nothing here yet", detail: "Send a message to get this session going.")
            } else if link.isOnline { Skeleton(height: 44); Skeleton(height: 44) }
          }
          ForEach(rows) { row in
            switch row {
            case .item(let i):
              ItemRow(item: i, failed: i.toolId.flatMap { stream.toolResults[$0] } ?? false, done: i.toolId.map { stream.toolResults[$0] != nil } ?? false)
            case .steps(let list): StepsRow(items: list, results: stream.toolResults)
            }
          }
          if project?.status == "working" && (link.asksFor(projectId)).isEmpty { TypingRow() }
#if DEBUG
          if UserDefaults.standard.bool(forKey: "uiWide") {   // forced wide row: 40pt wider than the screen
            Color.red.opacity(0.5).frame(width: UIScreen.main.bounds.width + 40, height: 8)
          }
#endif
          Color.clear.frame(height: 1).id("end")
        }
        .chatStackFrame()
        .padding(.horizontal, Space.l).padding(.top, Space.s)
        .frame(width: clampedWidth(geo.size.width))
      }
      .chatScrollFrame()
      .chatLayoutProbe { scroll, stack, row in
        let w = UIScreen.main.bounds.width
        let si = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets ?? .zero
        link.diag("assistant row inset \(Int(row - (scroll.minX.isFinite ? scroll.minX : 0)))pt (row minX \(Int(row))) scroll x=\(scroll.minX) w=\(scroll.width) stack x=\(stack.minX) w=\(stack.width) screen w=\(Int(w)) safe l/r=\(Int(si.left))/\(Int(si.right)) keyboard=\(keyboardShown) streaming=\(project?.status == "working") scene=\(String(describing: scenePhase)) project=\(projectId)")
        return nil
      }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardShown = true }
      .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardShown = false }
      .dismissKeyboardOnTapOutside()
            .onChange(of: stream.items.count) { _ in
        if stream.prependTick != lastPrependTick {   // older messages were prepended: keep the reader where they were
          lastPrependTick = stream.prependTick
          if let a = olderAnchor, let row = rowId(of: a) { proxy.scrollTo(row, anchor: .top) }
          olderAnchor = nil
          return
        }
        withAnimation { proxy.scrollTo("end") }
        if !stream.items.isEmpty { reachedEnd = true }
      }
      .onChange(of: link.asksFor(projectId).count) { _ in withAnimation { proxy.scrollTo("end") } }
      .onAppear {
        proxy.scrollTo("end")
        if !stream.items.isEmpty { reachedEnd = true }
      }
      .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in userScrolled = true })
    }
    }
    .background(Theme.background)
    .navigationTitle(title.isEmpty ? (project?.name ?? "") : title)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .toolbar {
      if let m = teamMember {
        ToolbarItem(placement: .principal) {
          HStack(spacing: 8) {
            TeamAvatarView(link: link, member: m, size: 28)
            Text(m.name).font(.headline).lineLimit(1)
          }.accessibilityElement(children: .combine)
        }
      }
      ToolbarItem(placement: .navigationBarTrailing) {
        if canStop {
          Button { link.stop(projectId); UIImpactFeedbackGenerator(style: .medium).impactOccurred() } label: {
            Label("Stop", systemImage: "stop.fill").font(.footnote.weight(.semibold)).foregroundColor(Theme.danger)
          }
          .disabled(link.busy.contains("stop:\(projectId)"))
        } else { ConnectionBadge(state: link.state) }
      }
    }
    .safeAreaInset(edge: .bottom) { bottom }
    .onAppear { link.watch(projectId, sid: liveSid); link.requestProject(projectId) }
    .onDisappear { link.unwatch(projectId, sid: liveSid) }
    .onAppear { if !startsNew { LastOpened.set(project: projectId, sid: sid) } }
    .onAppear { if startsNew { link.resetFreshStarted(projectId); link.requestMembers(projectId); if !seededMember { seededMember = true; memberId = initialMember } } }   // a new visit to the card starts a new session again
    .onChange(of: link.freshStarted[projectId]) { started in if startsNew { sentFresh = started ?? false; if started == true { LastOpened.set(project: projectId, sid: nil) } } }
    .onAppear { link.projectVisible(projectId, true) }
    .onDisappear { link.projectVisible(projectId, false) }
  }

  private var bottom: some View {
    VStack(spacing: Space.s) {
      ForEach(link.asksFor(projectId)) { AskCard(link: link, ask: $0) }
      if let queued = link.queuedSend[projectId] {
        VStack(alignment: .trailing, spacing: 3) {
          Bubble(text: queued, mine: true, tint: Theme.accent.opacity(0.7))
          HStack(spacing: 4) { Image(systemName: "clock"); Text("Queued") }.font(.caption2).foregroundColor(Theme.muted)
        }.frame(maxWidth: .infinity, alignment: .trailing)
      }
      if let issue = link.sendIssue[projectId] {
        HStack(spacing: Space.s) {
          Image(systemName: "exclamationmark.circle")
          Text(Self.reason(issue.reason)).font(.footnote).lineLimit(2)
          Spacer(minLength: 0)
          Button("Retry") { link.retrySend(projectId) }.foregroundColor(Theme.accent)
          Button("Delete") { link.dismissIssue(projectId) }.foregroundColor(Theme.muted)
        }
        .font(.footnote.weight(.medium)).foregroundColor(Theme.danger)
        .padding(Space.m).background(Theme.danger.opacity(0.12), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
      }
      if startsNew && !sentFresh && !pickerMembers.isEmpty { whoPicker }
      if stream.parentFallback { Text("Showing parent session — worker transcript not found").font(.footnote).foregroundColor(Theme.muted) }
      if sid?.contains("|") != true { composer }   // a worker's transcript is read-only
    }
    .padding(.horizontal, Space.l).padding(.vertical, Space.s)
    .background(Theme.background.opacity(0.96))
  }

  private var pickerMembers: [MemberRow] { link.membersSupported ? (link.members[projectId] ?? []) : [] }

  /// "Who?": Me (default) or one team member; the name is the main line and the role a muted second line.
  private var whoPicker: some View {
    let current = pickerMembers.first { $0.id == memberId }
    return VStack(alignment: .leading, spacing: 0) {
      Button { withAnimation { whoOpen.toggle() } } label: {
        HStack(spacing: Space.s) {
          Text("Who?").font(.footnote).foregroundColor(Theme.muted)
          Text(current?.name ?? String(localized: "Me")).font(.footnote.weight(.semibold))
          Spacer(minLength: 0)
          Image(systemName: whoOpen ? "chevron.down" : "chevron.up").font(.caption2).foregroundColor(Theme.muted)
        }.padding(Space.m).contentShape(Rectangle())
      }.buttonStyle(.plain)
      if whoOpen {
        VStack(alignment: .leading, spacing: 0) {
          whoRow(id: nil, name: String(localized: "Me"), role: "")
          ForEach(pickerMembers) { whoRow(id: $0.id, name: $0.name, role: $0.role) }
        }
      }
    }
    .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
  }

  private func whoRow(id: String?, name: String, role: String) -> some View {
    Button { memberId = id; withAnimation { whoOpen = false } } label: {
      HStack(spacing: Space.s) {
        VStack(alignment: .leading, spacing: 1) {
          Text(name).font(.subheadline)
          if !role.isEmpty { Text(role).font(.caption).foregroundColor(Theme.muted).lineLimit(1).truncationMode(.tail) }
        }
        Spacer(minLength: 0)
        if memberId == id { Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundColor(Theme.accent) }
      }.padding(.horizontal, Space.m).padding(.vertical, Space.s).contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  private var composer: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
    if teamMember == nil { VoiceConversationBar(voice: voice, link: link, project: projectId, sid: followMain ? nil : sid) }
    ComposerBar(placeholder: teamMember.map { LocalizedStringKey("Message \($0.name)") } ?? "Message this project", canSendExtra: link.isOnline, busy: link.busy.contains("send:\(projectId)"), uploads: link.uploads(for: projectId), request: $composerRequest) { text, files in
      // the picked session gets the message (the desktop routes it to the tab running that session)
      link.sendToProject(projectId, text, fresh: startsNew && !sentFresh, attachments: files, sid: followMain ? nil : sid, member: startsNew && !sentFresh ? pickerMembers.first { $0.id == memberId }?.id : nil)
    }
    }
  }

  static func reason(_ r: String) -> String {
    switch r {
    case "offline": return String(localized: "Not sent, offline")
    case "busy": return String(localized: "Your agent is busy right now")
    case "locked": return String(localized: "This session is locked on your Mac")
    case "not-running": return String(localized: "This project isn't running")
    case "rate-limited": return String(localized: "Too many messages, slow down")
    case "too-large": return String(localized: "Message is too long")
    case "bad-attachment": return String(localized: "The attachment expired or was refused, attach it again")
    case "empty": return String(localized: "Message is empty")
    case "not-allowed": return String(localized: "Not allowed")
    default: return String(localized: "Couldn't send")
    }
  }
}

/// A collapsed run of tool steps.
struct StepsRow: View {
  let items: [HQItem]
  let results: [String: Bool]
  var body: some View {
    let failed = items.contains { $0.toolId.flatMap { results[$0] } ?? false }
    let allDone = items.allSatisfy { $0.toolId.map { results[$0] != nil } ?? false }
    HStack(spacing: 6) {
      Image(systemName: failed ? "xmark.circle.fill" : (allDone ? "checkmark.circle.fill" : "gearshape.fill"))
        .foregroundColor(failed ? Theme.danger : (allDone ? Theme.working : Theme.muted))
      Text("\(items.count) steps · \(items.last?.text ?? "")").lineLimit(1).truncationMode(.middle)
    }
    .font(.caption).foregroundColor(Theme.muted)
    .padding(.horizontal, 10).padding(.vertical, 5)
    .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous).stroke(Theme.stroke))
    .chatRowWidth(.leading)
  }
}

/// "HQ (or a session) is starting": a quiet spinner row instead of an empty screen.
struct StartingRow: View {
  let text: LocalizedStringKey
  var body: some View {
    HStack(spacing: Space.m) {
      ProgressView()
      Text(text).font(.subheadline).foregroundColor(Theme.muted)
      Spacer(minLength: 0)
    }
    .card()
  }
}

/// Trailing swipe revealing a destructive "Stop" action. The rows live in a ScrollView (not a List), so
/// List.swipeActions is unavailable; this mimics it. The action only asks for confirmation, it never stops directly.
private struct SwipeStop: ViewModifier {
  let enabled: Bool
  let action: () -> Void
  @State private var offset: CGFloat = 0
  @State private var dragStart: CGFloat?
  private let width: CGFloat = 84

  func body(content: Content) -> some View {
    if !enabled { content } else {
      ZStack(alignment: .trailing) {
        Button { withAnimation { offset = 0 }; action() } label: {
          Text("Stop").font(.subheadline.weight(.semibold)).foregroundColor(.white)
            .frame(width: width).frame(maxHeight: .infinity).background(Theme.danger).clipShape(RoundedRectangle(cornerRadius: 12))
        }.opacity(offset < 0 ? 1 : 0)
        content.offset(x: offset)
          .overlay {
            // An open row swallows taps: tapping closes the swipe instead of opening the session.
            if offset < 0 { Color.clear.contentShape(Rectangle()).offset(x: offset).onTapGesture { withAnimation { offset = 0 } } }
          }
          .simultaneousGesture(DragGesture(minimumDistance: 24).onChanged { v in
            guard abs(v.translation.width) > abs(v.translation.height) else { return }
            if dragStart == nil { dragStart = offset }
            offset = min(0, max(-width, (dragStart ?? 0) + v.translation.width))
          }.onEnded { v in
            let start = dragStart ?? offset
            dragStart = nil
            guard abs(v.translation.width) > abs(v.translation.height) else { withAnimation { offset = 0 }; return }
            withAnimation { offset = start + v.translation.width < -width / 2 ? -width : 0 }
          })
          .accessibilityAction(named: Text("Stop")) { action() }
      }
    }
  }
}
