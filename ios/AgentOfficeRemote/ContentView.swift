import SwiftUI
import Combine
import PhotosUI

/// On iPad the phone layout would stretch across the whole window; keep it a centered readable column there.
/// iPhone is untouched (the modifier is a no-op unless the idiom is iPad).
private struct ReadableColumn: ViewModifier {
  var maxWidth: CGFloat = 760
  func body(content: Content) -> some View {
    if UIDevice.current.userInterfaceIdiom == .pad {
      content
        .frame(maxWidth: maxWidth)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.ignoresSafeArea())
    } else {
      content
    }
  }
}

extension View {
  func readableColumn(maxWidth: CGFloat = 760) -> some View { modifier(ReadableColumn(maxWidth: maxWidth)) }
}

struct ContentView: View {
  @ObservedObject var link: WorkletModel
  @State private var tab = UserDefaults.standard.integer(forKey: "uiTab")
  @State private var dismissedVpn: String?

  /// The newest open VPN request that was not dismissed on this phone. Expiry is the Mac's call (it removes the request).
  private var vpnItem: VpnRequest? {
    guard link.hasPairing else { return nil }
    let open = link.vpnRequests.filter { $0.id != dismissedVpn }
    return open.max { $0.expiresAt < $1.expiresAt }
  }

  private var vpnSheetItem: Binding<VpnRequest?> {
    Binding<VpnRequest?>(
      get: { vpnItem },
      set: { newValue in if newValue == nil, let id = vpnItem?.id { dismissedVpn = id } })
  }

  var body: some View {
    Group {
      if link.hasPairing {
        TabView(selection: $tab) {
          OfficeView(link: link).tabItem { Label("Office", systemImage: "building.2.fill") }.tag(0)
            .badge(link.projects.filter { $0.status == "approval" }.count)
          HQView(link: link).tabItem { Label("HQ", systemImage: "bubble.left.and.bubble.right.fill") }.tag(1)
            .badge(link.needsYou.count)
          if link.teamSupported {
            TeamView(link: link).tabItem { Label("Team", systemImage: "person.2.fill") }.tag(4)
          }
          ReportsView(link: link).tabItem { Label("Reports", systemImage: "doc.text.fill") }.tag(2)
          SettingsView(link: link).tabItem { Label("Settings", systemImage: "gearshape.fill") }.tag(3)
        }
        .tint(Theme.accent)
        .readableColumn()
        .transition(.opacity)
      } else {
        OnboardingView(link: link).transition(.opacity)
      }
    }
    .animation(.easeInOut(duration: 0.35), value: link.hasPairing)
    .sheet(item: vpnSheetItem) { req in
      VpnCodeSheet(link: link, request: req, onClose: { dismissedVpn = req.id })
    }
    .onChange(of: link.openProjectId) { id in if id != nil { tab = 0 } }
    .onChange(of: link.hasPairing) { paired in
      if paired { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    }
  }
}

// MARK: - VPN code

/// Asks for the one-time code (or password) a VPN login on the Mac is waiting for. The field is cleared as soon as the
/// code is sent and the secret is never stored.
struct VpnCodeSheet: View {
  @ObservedObject var link: WorkletModel
  let request: VpnRequest
  let onClose: () -> Void
  @State private var code = ""

  private var busy: Bool { link.busy.contains("vpn:\(request.id)") }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          SecureField(request.isPassword ? "Password" : "One-time code", text: $code)
            .textContentType(request.isPassword ? .password : .oneTimeCode)
            .keyboardType(request.isPassword ? .default : .numberPad)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .onChange(of: code) { v in if v.count > 256 { code = String(v.prefix(256)) } }
          if let issue = link.vpnIssue { Text(issue).font(.footnote).foregroundColor(.red) }
        } header: { Text(request.profile) } footer: {
          Text(request.isPassword ? "Agent Office on your Mac is waiting for the VPN password." : "Agent Office on your Mac is waiting for the VPN code.")
        }
        Section {
          Button {
            let c = code
            code = ""
            link.submitVpnCode(request, code: c)
          } label: {
            HStack { Text("Connect").fontWeight(.semibold); Spacer(); if busy { ProgressView() } }
          }
          .disabled(!link.isOnline || busy || code.isEmpty)
          Button("Cancel", role: .cancel) { link.cancelVpn(request); onClose() }
            .disabled(!link.isOnline || busy)
          Button("Close") { onClose() }   // local only: the request stays open on the Mac
        }
      }
      .navigationTitle("VPN")
      .navigationBarTitleDisplayMode(.inline)
    }
    .presentationDetents([.medium])
  }
}

// MARK: - Shared pieces

struct EmptyState: View {
  let icon: String
  let title: LocalizedStringKey
  let detail: LocalizedStringKey
  var body: some View {
    VStack(spacing: Space.m) {
      ZStack {
        Circle().fill(Theme.accent.opacity(0.12)).frame(width: 84, height: 84)
        Image(systemName: icon).font(.system(size: 34, weight: .medium)).foregroundColor(Theme.accent)
      }
      Text(title).font(.headline)
      Text(detail).font(.subheadline).foregroundColor(Theme.muted).multilineTextAlignment(.center)
    }
    .padding(Space.xl).frame(maxWidth: .infinity).padding(.top, 60)
  }
}

struct Skeleton: View {
  @State private var on = false
  var height: CGFloat = 78
  var body: some View {
    RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
      .fill(Theme.card).frame(height: height)
      .opacity(on ? 0.45 : 1)
      .onAppear { withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { on = true } }
  }
}

struct OfflineBanner: View {
  let text: LocalizedStringKey
  var body: some View {
    HStack(spacing: Space.s) {
      Image(systemName: "wifi.slash")
      Text(text).font(.footnote.weight(.medium))
      Spacer()
    }
    .foregroundColor(Theme.approval).padding(Space.m)
    .background(Theme.approval.opacity(0.12), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
  }
}

// MARK: - Office

/// A group heading in the Office list: the desktop's group color as a dot, the name and the project count.
struct GroupHeader: View {
  let name: String
  let color: String
  let count: Int
  var body: some View {
    HStack(spacing: Space.s) {
      if let c = Theme.groupColor(color) { Circle().fill(c).frame(width: 9, height: 9) }
      Text(name).font(.footnote.weight(.semibold)).foregroundColor(Theme.muted).lineLimit(1)
      Text("\(count)").font(.footnote.monospacedDigit()).foregroundColor(Theme.faint)
      Spacer()
    }
    .padding(.top, Space.s).padding(.horizontal, Space.xs)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

struct OfficeView: View {
  @ObservedObject var link: WorkletModel
  // Demo/screenshot hook: launch with `-uiProject YES` (or `-uiSession YES`) to open the first project that needs approval.
  @State private var showFirst = UserDefaults.standard.bool(forKey: "uiProject") || UserDefaults.standard.bool(forKey: "uiSession")
  @State private var tappedProject: String?

  private var sorted: [Project] {
    let rank = ["approval": 0, "working": 1, "idle": 2]
    return link.projects.sorted { (rank[$0.status] ?? 3, $0.name) < (rank[$1.status] ?? 3, $1.name) }
  }

  /// Sections in the desktop's order (ungrouped first); one flat section when the desktop sends no groups.
  private var sections: [ProjectSection] {
    ProjectGrouping.sections(rows: sorted.map { ($0.id, $0.group) }, groups: link.groups, pins: Dictionary(uniqueKeysWithValues: link.projects.map { ($0.id, $0.pin) }))
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: Space.m) {
          if !link.isOnline && link.hasView { OfflineBanner(text: "Offline. Showing the last known state.") }
          if link.hasView {
            summary
            if link.projects.isEmpty {
              EmptyState(icon: "tray", title: "No projects yet", detail: "Projects you open in Agent Office show up here.")
            } else {
              ForEach(Array(sections.enumerated()), id: \.offset) { _, s in
                if s.pinned { GroupHeader(name: NSLocalizedString("Pinned", comment: "Header of the pinned projects group"), color: "", count: s.ids.count) }
                else if !s.name.isEmpty { GroupHeader(name: s.name, color: s.color, count: s.ids.count) }
                else if sections.contains(where: { $0.pinned }) { GroupHeader(name: NSLocalizedString("No group", comment: "Header of the ungrouped projects below the pinned ones"), color: "", count: s.ids.count) }
                ForEach(s.ids, id: \.self) { id in
                  if let p = link.projects.first(where: { $0.id == id }) {
                    NavigationLink { ProjectView(link: link, projectId: p.id) } label: { ProjectCard(project: p) }.buttonStyle(.plain)
                  }
                }
              }
            }
            MachinesSection(link: link)
          } else if link.isOnline || link.state == "connecting" || link.state == "starting" {
            if link.connectingLong && !link.isOnline {
              Text("Still trying… check the Mac is awake and online; VPNs can block the connection.")
                .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.vertical, Space.s)
            }
            Skeleton(height: 64); Skeleton(); Skeleton()
          } else {
            EmptyState(icon: "wifi.slash", title: "Can't reach your Mac", detail: "Make sure Agent Office is running on your Mac. This screen updates by itself.")
          }
        }
        .padding(.horizontal, Space.l).padding(.bottom, Space.xl)
      }
      .background(Theme.background)
      .navigationTitle("Office")
      .task {   // v3.180: the Mac pushes only on change; ask for the list again every 10 s while this tab is visible
        while !Task.isCancelled {
          link.refreshOffice()
          link.requestMachines()
          try? await Task.sleep(nanoseconds: 10_000_000_000)
        }
      }
      .navigationDestination(isPresented: $showFirst) {
        if let p = sorted.first { ProjectView(link: link, projectId: p.id) }
      }
      .navigationDestination(isPresented: Binding(get: { tappedProject != nil }, set: { if !$0 { tappedProject = nil } })) {
        if let id = tappedProject { ProjectView(link: link, projectId: id) }
      }
      .onAppear { takeTappedProject() }
      .onChange(of: link.openProjectId) { _ in takeTappedProject() }
      .toolbar { ToolbarItem(placement: .navigationBarTrailing) { ConnectionBadge(state: link.state) } }
    }
  }

  /// A tapped push notification names a project: open it here and clear the request.
  private func takeTappedProject() {
    guard let id = link.openProjectId else { return }
    link.openProjectId = nil
    tappedProject = id
  }

  private var summary: some View {
    let working = link.projects.reduce(0) { $0 + $1.working }
    let approvals = link.projects.filter { $0.status == "approval" }.count
    return HStack(spacing: Space.m) {
      tile(value: working, label: "Working", color: Theme.working)
      tile(value: approvals, label: "Need approval", color: Theme.approval)
      tile(value: link.projects.count, label: "Projects", color: Theme.accent)
    }
  }

  private func tile(value: Int, label: LocalizedStringKey, color: Color) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("\(value)").font(.title2.weight(.bold).monospacedDigit()).foregroundColor(color)
      Text(label).font(.caption).foregroundColor(Theme.muted).lineLimit(1).minimumScaleFactor(0.8)
    }
    .card()
  }
}

struct ProjectCard: View {
  let project: Project
  @AppStorage(LastOpened.projectKey) private var lastProject = ""

  private var icon: String {
    switch project.status {
    case "working": return "waveform"
    case "approval": return "hand.raised.fill"
    default: return "moon.zzz.fill"
    }
  }
  private var engine: String {
    switch project.engine {
    case "agy": return "Antigravity"
    case "commandcode": return "Command Code"
    case "opencode": return "OpenCode"
    default: return "Claude"
    }
  }

  var body: some View {
    let c = Theme.color(for: project.status)
    HStack(alignment: .top, spacing: Space.m) {
      Image(systemName: icon).font(.headline).foregroundColor(c).frame(width: 38, height: 38)
        .background(c.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          if project.pin > 0 { Image(systemName: "pin.fill").font(.caption).foregroundColor(Theme.muted).accessibilityLabel("Pinned") }
          Text(project.name).font(.headline).lineLimit(1)
          Spacer(minLength: Space.s)
          StatusPill(status: project.status)
        }
        HStack {
          Text("\(engine) · \(project.sessions) sessions · \(project.working) working").font(.footnote).foregroundColor(Theme.muted)
          Spacer(minLength: 0)
          Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundColor(Theme.muted)
        }
        if project.status == "approval" {
          Label("Needs your approval. Tap to review.", systemImage: "lock.shield").font(.footnote.weight(.medium)).foregroundColor(Theme.approval)
        } else if let tool = project.tool, project.status == "working" {
          Label(tool, systemImage: "terminal").font(.footnote).foregroundColor(Theme.muted).lineLimit(1)
        } else if project.attention == "done" {
          Label("Finished", systemImage: "checkmark.circle.fill").font(.footnote).foregroundColor(Theme.working)
        }
      }
    }
    .card(active: lastProject == project.id)
    .accessibilityValue(lastProject == project.id ? Text("Current project") : Text(""))
  }
}

// MARK: - HQ chat

struct HQView: View {
  @ObservedObject var link: WorkletModel
  @State private var composerRequest = ComposerRequest()

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
      NeedsYouStrip(link: link)
        .task {   // v3.181: ask the Mac for the board rows while the HQ tab is visible (it does not push them)
          while !Task.isCancelled {
            link.requestBoard()
            try? await Task.sleep(nanoseconds: 15_000_000_000)
          }
        }
      ScrollViewReader { proxy in
        ScrollView {
          LazyVStack(spacing: 6) {
            if !link.isOnline { OfflineBanner(text: "Offline. Orders can't be sent right now.").padding(.bottom, Space.s) }
            if link.hqItems.isEmpty && link.outbox.isEmpty && link.sessionEnded == nil {
              EmptyState(icon: "bubble.left.and.bubble.right", title: "Talk to HQ", detail: "Send an order and follow HQ's replies here.")
              VStack(spacing: Space.s) {
                Button { composerRequest.fill(nil) } label: { Label("Send first order", systemImage: "paperplane.fill").font(.subheadline.weight(.semibold)) }
                  .buttonStyle(.borderedProminent).tint(Theme.accent)
                ForEach(["Give me a status of every project", "What needs my attention?"], id: \.self) { example in
                  Button { composerRequest.fill(String(localized: String.LocalizationValue(example))) } label: {
                    Text(String(localized: String.LocalizationValue(example))).font(.footnote).padding(.horizontal, Space.m).padding(.vertical, 6)
                      .background(Theme.card, in: Capsule()).overlay(Capsule().stroke(Theme.stroke))
                  }.buttonStyle(.plain)
                }
              }
            }
            ForEach(link.hqItems) { item in ItemRow(item: item, failed: item.toolId.flatMap { link.toolResults[$0] } ?? false, done: item.toolId.map { link.toolResults[$0] != nil } ?? false) }
            ForEach(link.outbox) { m in OutRow(message: m, retry: { link.retry(m.id) }, discard: { link.discard(m.id) }) }
            if link.isOnline && link.sessionEnded != nil && (!link.outbox.isEmpty || link.hqStatus == "working" || link.hqItems.isEmpty) {
              StartingRow(text: "HQ is getting ready. Its answers will show up here.")
            } else if link.hqStatus == "working" { TypingRow() }
            Color.clear.frame(height: 1).id("end")
          }
          .padding(.horizontal, Space.l).padding(.top, Space.s)
        }
        .dismissKeyboardOnTapOutside()
        .onChange(of: link.hqItems.count) { _ in withAnimation { proxy.scrollTo("end") } }
        .onChange(of: link.outbox.count) { _ in withAnimation { proxy.scrollTo("end") } }
        .onAppear { proxy.scrollTo("end") }
      }
      }
      .background(Theme.background)
      .navigationTitle("HQ")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .navigationBarTrailing) { ConnectionBadge(state: link.state) } }
      .safeAreaInset(edge: .bottom) { composer }
    }
  }

  private var composer: some View {
    ComposerBar(placeholder: "Message HQ", animateSend: true, request: $composerRequest) { text, _ in link.sendHq(text) }
      .padding(.horizontal, Space.l).padding(.vertical, Space.s)
      .background(Theme.background.opacity(0.96))
  }
}

/// The message composer with its own draft state. Keeping `draft` here (not in the chat screen) means a keystroke
/// invalidates only this small view, not the transcript above it, so the chat keeps its scroll position.
struct ComposerBar: View {
  let placeholder: LocalizedStringKey
  var canSendExtra = true
  var busy = false
  var animateSend = false
  /// Set `text` to prefill the field, or just bump `tick` to focus it.
  /// Set to show the paperclip (photos and files); the finished uploads' ids go to `onSend`.
  var uploads: UploadCenter? = nil
  @Binding var request: ComposerRequest
  let onSend: (String, [String]) -> Void
  /// Bumped when the uploads change, so the send button follows them (the center is not a parent's observed object).
  @State private var uploadsTick = 0
  @State private var showPhotos = false
  @State private var showFiles = false
  @State private var photoItem: PhotosPickerItem?
  @State private var draft = ""
  @State private var composerReset = ComposerReset()
  @StateObject private var dictation = Dictation()
  @FocusState private var focused: Bool

  private var canSend: Bool { (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(uploads?.readyIds.isEmpty ?? true)) && canSendExtra && !(uploads?.busy ?? false) }

  var body: some View {
    let _ = uploadsTick   // read so the send button re-evaluates when an upload finishes
    VStack(alignment: .leading, spacing: Space.xs) {
      if let uploads { AttachStrip(uploads: uploads) }
      row
    }
    .onReceive(uploads?.objectWillChange.receive(on: RunLoop.main).eraseToAnyPublisher() ?? Empty<Void, Never>().eraseToAnyPublisher()) { _ in uploadsTick &+= 1 }
  }

  private var row: some View {
    HStack(alignment: .bottom, spacing: Space.s) {
      if let uploads {
        Menu {
          Button { showPhotos = true } label: { Label("Photo", systemImage: "photo") }
          Button { showFiles = true } label: { Label("File", systemImage: "doc") }
        } label: {
          Image(systemName: "paperclip").font(.title3).foregroundColor(Theme.muted).frame(width: 36, height: 40)
        }
        .accessibilityLabel(Text("Attach"))
        .photosPicker(isPresented: $showPhotos, selection: $photoItem, matching: .images)
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: false) { result in
          if case .success(let urls) = result, let url = urls.first { uploads.addFile(url) }
        }
        .onChange(of: photoItem) { item in
          guard let item else { return }
          photoItem = nil
          Task { await uploads.addPhoto(item) }
        }
      }
      TextField(placeholder, text: $draft, axis: .vertical)
        .lineLimit(1...5).focused($focused).id(composerReset.token)
        .onChange(of: draft) { new in ComposerReset.filter($composerReset, draft: $draft, new: new) }
        .padding(.horizontal, Space.m).padding(.vertical, 10)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.composer, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.composer, style: .continuous).stroke(Theme.stroke))
      DictationButton(text: $draft, dictation: dictation)
      Button {
        let text = draft
        let files = uploads?.readyIds ?? []
        dictation.stop(); onSend(text, files)
        if !files.isEmpty { uploads?.consumed() }
        ComposerReset.clear($composerReset, draft: $draft, focused: $focused, sent: text)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
      } label: {
        Group {
          if busy { ProgressView().tint(Theme.onAccent) }
          else { Image(systemName: "arrow.up").font(.headline.weight(.bold)) }
        }
        .foregroundColor(canSend ? Theme.onAccent : Theme.muted)
        .frame(width: 40, height: 40)
        .background(canSend ? Theme.accent : Theme.card, in: Circle())
      }
      .disabled(!canSend)
      .animation(animateSend ? .easeInOut(duration: 0.15) : nil, value: canSend)
    }
    .onChange(of: request) { r in
      if let t = r.text { draft = t }
      focused = true
    }
  }
}

struct ComposerRequest: Equatable {
  var text: String? = nil
  var tick = 0
  mutating func fill(_ t: String?) { text = t; tick += 1 }
}

/// Keeps a message composer clear after sending. Keyboard dictation leaves marked (uncommitted) text in the
/// underlying text view, and its finalization can re-insert the phrase after the binding was reset, so a plain
/// `draft = ""` leaves the sent text in the field. Clearing recreates the field (dropping marked text), clears again
/// on the next runloop, and ignores a late insert that equals the text just sent.
struct ComposerReset {
  var token = 0          // bump to recreate the text field with `.id(token)`
  var lastSent = ""      // trimmed text that was just sent; a late dictation insert of it is dropped

  static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

  /// Call right after handing `sent` to the transport.
  static func clear(_ reset: Binding<ComposerReset>, draft: Binding<String>, focused: FocusState<Bool>.Binding, sent: String) {
    let wasFocused = focused.wrappedValue
    reset.wrappedValue.lastSent = trimmed(sent)
    reset.wrappedValue.token += 1
    draft.wrappedValue = ""
    focused.wrappedValue = false          // ends the dictation session and commits marked text
    DispatchQueue.main.async {
      draft.wrappedValue = ""
      if wasFocused { focused.wrappedValue = true }   // keep the keyboard open
    }
  }

  /// Call from `.onChange(of: draft)`.
  static func filter(_ reset: Binding<ComposerReset>, draft: Binding<String>, new: String) {
    let last = reset.wrappedValue.lastSent
    if last.isEmpty || new.isEmpty { return }
    if trimmed(new) == last { draft.wrappedValue = "" } else { reset.wrappedValue.lastSent = "" }
  }
}

extension View {
  @ViewBuilder func scrollDismissesKeyboardIfAvailable() -> some View {
    if #available(iOS 16.0, *) { self.scrollDismissesKeyboard(.interactively) } else { self }
  }

  /// Dismiss the keyboard by dragging the list or by tapping outside the text field. The tap is a simultaneous
  /// gesture, so buttons, links and rows inside the list still receive their own taps.
  func dismissKeyboardOnTapOutside() -> some View {
    self.scrollDismissesKeyboardIfAvailable()
      .simultaneousGesture(TapGesture().onEnded {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
      })
  }
}

struct Bubble: View {
  let text: String
  let mine: Bool
  var tint: Color? = nil
  var body: some View {
    if mine || tint != nil {
      // Studio's person bubble: warm beige pill on the right (tinted for send errors or pending sends).
      Text(Self.markdown(text)).font(.body)
        .foregroundColor(tint == nil ? Theme.text : Theme.onAccent)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(tint ?? Theme.userBubble, in: RoundedRectangle(cornerRadius: Radius.bubble, style: .continuous))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)   // wrap long unbroken strings inside the bubble
        .padding(.leading, 48)                           // keeps the bubble off the far edge, like the old Spacer
        .frame(maxWidth: .infinity, alignment: .trailing)
    } else {
      // Studio's assistant text: plain serif on the surface, no pill.
      Text(Self.markdown(text)).font(Theme.assistantFont()).lineSpacing(5)
        .foregroundColor(Theme.text)
        .chatRowWidth(.leading)   // wrap at the proposed width; never take the text's ideal (single line) width
        .padding(.vertical, 4)
        .chatAssistantRowFrame()
        .textSelection(.enabled)
    }
  }
  static func markdown(_ s: String) -> AttributedString {
    (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
  }
}

struct ItemRow: View {
  let item: HQItem
  let failed: Bool
  let done: Bool
  var body: some View {
    switch item.kind {
    case "user", "command": Bubble(text: item.text, mine: true)
    case "assistant": Bubble(text: item.text, mine: false)
    case "error": Bubble(text: item.text, mine: false, tint: Theme.danger.opacity(0.85))
    case "tool":
      HStack(spacing: 6) {
        Image(systemName: failed ? "xmark.circle.fill" : (done ? "checkmark.circle.fill" : "gearshape.fill"))
          .foregroundColor(failed ? Theme.danger : (done ? Theme.working : Theme.muted))
        Text(item.text).lineLimit(1).truncationMode(.middle)
      }
      .font(.caption).foregroundColor(Theme.muted)
      .padding(.horizontal, 10).padding(.vertical, 5)
      .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous).stroke(Theme.stroke))
      .chatRowWidth(.leading)
    default:
      Text(item.text).font(.caption).foregroundColor(Theme.muted).multilineTextAlignment(.center).chatRowWidth(.center)
    }
  }
}

struct OutRow: View {
  let message: OutMessage
  let retry: () -> Void
  let discard: () -> Void
  var body: some View {
    VStack(alignment: .trailing, spacing: 3) {
      Bubble(text: message.text, mine: true, tint: message.status == .rejected ? Theme.danger.opacity(0.8) : Theme.accent.opacity(message.status == .delivered ? 1 : 0.7))
      HStack(spacing: 4) {
        switch message.status {
        case .sending: ProgressView().scaleEffect(0.6); Text("Sending")
        case .queued: Image(systemName: "clock"); Text("Queued on your Mac")
        case .delivered: Image(systemName: "checkmark"); Text("Delivered")
        case .rejected:
          Image(systemName: "exclamationmark.circle"); Text(Self.reason(message.reason))
          Button("Retry", action: retry).foregroundColor(Theme.accent)
          Button("Delete", action: discard).foregroundColor(Theme.muted)
        }
      }
      .font(.caption2).foregroundColor(message.status == .rejected ? Theme.danger : Theme.muted)
    }
    .chatRowWidth(.trailing)
  }
  static func reason(_ r: String?) -> String {
    switch r {
    case "offline": return String(localized: "Not sent, offline")
    case "busy": return String(localized: "HQ is busy")
    case "rate-limited": return String(localized: "Too many messages, slow down")
    case "no-hq": return String(localized: "HQ isn't available")
    case "empty": return String(localized: "Message is empty")
    case "too-large": return String(localized: "Message is too long")
    case "not-allowed": return String(localized: "Not allowed")
    default: return String(localized: "Couldn't send")
    }
  }
}

struct TypingRow: View {
  @State private var phase = 0
  let timer = Timer.publish(every: 0.4, on: .main, in: .common).autoconnect()
  var body: some View {
    HStack(spacing: 5) {
      ForEach(0..<3) { i in Circle().fill(Theme.muted).frame(width: 7, height: 7).opacity(phase == i ? 1 : 0.35) }
    }
    .padding(.horizontal, 14).padding(.vertical, 13)
    .background(Theme.card, in: RoundedRectangle(cornerRadius: Radius.bubble, style: .continuous))
    .frame(maxWidth: .infinity, alignment: .leading)
    .onReceive(timer) { _ in phase = (phase + 1) % 3 }
  }
}

// MARK: - Reports

struct ReportsView: View {
  @ObservedObject var link: WorkletModel
  // Demo/screenshot hook: launch with `-uiReportDetail YES` to open the first report.
  @State private var showFirst = UserDefaults.standard.bool(forKey: "uiReportDetail")
  @State private var showMeetings = UserDefaults.standard.bool(forKey: "uiMeetingsMock")

  var body: some View {
    NavigationStack {
      ScrollView {
        if link.meetingsSupported || MeetingsModel.mock {   // Meetings is a section of Reports, only with the Mac's `meetings` cap
          Picker("", selection: $showMeetings) { Text("Reports").tag(false); Text("Meetings").tag(true) }
            .pickerStyle(.segmented).padding(.horizontal, Space.l).padding(.vertical, Space.s)
        }
        if showMeetings && (link.meetingsSupported || MeetingsModel.mock) {
          MeetingsView(link: link).padding(.horizontal, Space.l).padding(.bottom, Space.xl)
        } else {
        LazyVStack(spacing: Space.m) {
          if !link.reportsLoaded {
            if link.isOnline { Skeleton(); Skeleton(); Skeleton() }
            else { EmptyState(icon: "wifi.slash", title: "Can't reach your Mac", detail: "Reports load when you are back online.") }
          } else if link.reports.isEmpty {
            EmptyState(icon: "doc.text", title: "No reports yet", detail: "Reports from your agents will appear here.")
          } else {
            ForEach(link.reports) { r in
              NavigationLink { ReportDetail(report: r) } label: { ReportRow(report: r) }.buttonStyle(.plain)
            }
          }
        }
        .padding(.horizontal, Space.l).padding(.bottom, Space.xl)
        }
      }
      .background(Theme.background)
      .refreshable { await link.refreshReports() }
      .navigationDestination(isPresented: $showFirst) { if let r = link.reports.first { ReportDetail(report: r) } }
      .navigationTitle("Reports")
      .toolbar { ToolbarItem(placement: .navigationBarTrailing) { ConnectionBadge(state: link.state) } }
    }
  }
}

struct ReportRow: View {
  let report: Report
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(report.project).font(.caption.weight(.semibold)).foregroundColor(Theme.accent)
        Spacer()
        Text(relativeTime(report.date)).font(.caption).foregroundColor(Theme.muted)
      }
      Text(report.title).font(.headline).foregroundColor(Theme.text).multilineTextAlignment(.leading)
      Text(report.summary).font(.subheadline).foregroundColor(Theme.muted).lineLimit(2).multilineTextAlignment(.leading)
    }
    .card()
  }
}

struct ReportDetail: View {
  let report: Report
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.m) {
        Text(report.project).font(.subheadline.weight(.semibold)).foregroundColor(Theme.accent)
        Text(report.title).font(.title2.weight(.bold))
        Text(report.date.formatted(.dateTime.day().month(.abbreviated).year().hour().minute().locale(Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")))).font(.footnote).foregroundColor(Theme.muted)
        Text(Bubble.markdown(report.summary)).font(.body).textSelection(.enabled)
      }
      .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(Theme.background)
    .navigationBarTitleDisplayMode(.inline)
  }
}

// MARK: - Settings

struct SettingsView: View {
  @ObservedObject var link: WorkletModel
  @State private var confirm = false

  private var version: String {
    let i = Bundle.main.infoDictionary
    return "\(i?["CFBundleShortVersionString"] as? String ?? "?") (\(i?["CFBundleVersion"] as? String ?? "?"))"
  }

  var body: some View {
    NavigationStack {
      List {
        Section("Desktop") {
          row("Name", link.paired?.name ?? "-")
          HStack { Text("Connection"); Spacer(); ConnectionBadge(state: link.state) }
        }
        if !link.accounts.isEmpty {
          Section {
            ForEach(link.accounts) { AccountQuotaRow(account: $0) }
          } header: { Text("Accounts") } footer: { Text("Remaining usage per account, as the Mac shows it.") }
        }
        if !link.isDemo {
          Section {
            Button {
              link.setAway(!link.awayOn)
            } label: {
              HStack {
                Image(systemName: link.awayOn ? "lock.open.fill" : "lock.fill")
                Text(link.awayOn ? "Unlock screen" : "Lock screen").fontWeight(.semibold)
                Spacer()
                if link.busy.contains("away") { ProgressView() }
              }
            }
            .disabled(!link.isOnline || link.busy.contains("away"))
            if let issue = link.awayIssue { Text(issue).font(.footnote).foregroundColor(.red) }
          } header: { Text("Away mode") } footer: { Text("Blacks out and locks the Mac's screen. Unlocking needs Touch ID or the PIN on the Mac.") }
        }
        if link.isDemo {
          Section {
            Button("Exit demo", role: .destructive) { link.exitDemo() }
          } footer: { Text("This is sample data, not your Mac. Exit the demo to pair with a real Mac.") }
        } else {
          Section {
            Button("Unpair this Mac", role: .destructive) { confirm = true }
          } footer: { Text("Removes the pairing from this iPhone. Scan a new QR code to pair again.") }
        }
        Section("About") {
          row("Version", version)
          NavigationLink("Diagnostics") { DiagnosticsView(link: link) }
        }
      }
      .scrollContentBackground(.hidden)
      .listRowBackground(Theme.card)
      .background(Theme.background)
      .navigationTitle("Settings")
      .confirmationDialog("Unpair from this Mac?", isPresented: $confirm, titleVisibility: .visible) {
        Button("Unpair", role: .destructive) { link.unpair() }
      }
    }
  }

  private func row(_ title: LocalizedStringKey, _ value: String) -> some View {
    HStack { Text(title); Spacer(); Text(value).foregroundColor(Theme.muted) }
  }
}

struct DiagnosticsView: View {
  @ObservedObject var link: WorkletModel
  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 4) {
        if let f = link.fatalError { Text(f).font(.system(.caption, design: .monospaced)).foregroundColor(Theme.danger).textSelection(.enabled) }
        ForEach(Array(link.lines.enumerated()), id: \.offset) { _, l in
          Text(l).font(.system(.caption, design: .monospaced)).foregroundColor(Theme.muted).textSelection(.enabled)
        }
      }
      .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(Theme.background)
    .navigationTitle("Diagnostics")
    .navigationBarTitleDisplayMode(.inline)
  }
}


// MARK: - Needs you strip (HQ tab)

struct NeedsYouStrip: View {
  @ObservedObject var link: WorkletModel
  @State private var open = true

  private func reasonText(_ i: NeedsItem) -> LocalizedStringKey {
    switch i.reason {
    case "approval": return "Waiting for your approval"
    case "failed": return "Failed"
    case "blocked": return "Blocked"
    case "expired": return "Expired"
    case "rejected": return "Rejected"
    case "awaiting-consent": return "Waiting for consent"
    default: return "Lost"
    }
  }

  private func age(_ at: Int) -> String {
    guard at > 0 else { return "" }
    let m = max(0, Int(Date().timeIntervalSince1970 * 1000) - at) / 60_000
    return m < 60 ? "\(m)m" : m < 1440 ? "\(m / 60)h" : "\(m / 1440)d"
  }

  var body: some View {
    let items = link.needsYou
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        Button { withAnimation { open.toggle() } } label: {
          HStack {
            Text("Needs you").font(.caption.weight(.semibold)).textCase(.uppercase).foregroundColor(.secondary)
            Text("\(items.count)").font(.caption.weight(.semibold)).foregroundColor(.white)
              .padding(.horizontal, 6).padding(.vertical, 1).background(Capsule().fill(Color.red))
            Spacer()
            Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption).foregroundColor(.secondary)
          }
        }.buttonStyle(.plain)
        if open {
          ForEach(items.prefix(4)) { item in
            HStack(alignment: .top, spacing: Space.s) {
              Circle().fill(Color.red).frame(width: 8, height: 8).padding(.top, 6)
              VStack(alignment: .leading, spacing: 2) {
                Text(item.title.isEmpty ? item.project : item.title).font(.subheadline).lineLimit(2)
                HStack(spacing: 4) {
                  Text(item.project)
                  Text("·"); Text(reasonText(item))
                  if item.at > 0 { Text("·"); Text(age(item.at)) }
                }.font(.caption).foregroundColor(.secondary)
                if let why = link.retryIssue[item.id] { Text(why).font(.caption).foregroundColor(.red) }
              }
              Spacer(minLength: Space.s)
              if item.task != nil {
                if item.canRetry { Button("Retry") { link.retryTask(item) }.buttonStyle(.borderedProminent).controlSize(.small).disabled(!link.isOnline || link.busy.contains("retry:\(item.id)")) }
                Button("Dismiss") { link.dismissNeeds(item) }.buttonStyle(.bordered).controlSize(.small)
              } else {
                Text("Answer in Office").font(.caption).foregroundColor(Theme.accent)
              }
            }
          }
          if items.count > 4 { Text("+\(items.count - 4)").font(.caption).foregroundColor(.secondary) }
        }
      }
      .padding(Space.m)
      .background(RoundedRectangle(cornerRadius: Radius.card).fill(Theme.card))
      .padding(.horizontal, Space.l).padding(.top, Space.s)
    }
  }
}

/// One account's remaining usage: the 5 hour and weekly windows with the time until each resets.
/// A window whose reset time has passed reads 0 % used (like the Mac), and an elapsed limit is hidden; the view
/// redraws every 60 s so both are re-checked without new data.
struct AccountQuotaRow: View {
  let account: AccountQuota

  private func reset(_ at: Double?, _ now: Date) -> String {
    guard let at = at else { return "" }
    let secs = Int(at / 1000 - now.timeIntervalSince1970)
    if secs <= 0 { return "" }
    let h = secs / 3600, m = (secs % 3600) / 60
    return h >= 24 ? " · resets in \(h / 24)d \(h % 24)h" : h > 0 ? " · resets in \(h)h \(m)m" : " · resets in \(max(1, m))m"
  }

  private func line(_ name: String, _ w: QuotaWindow?, _ now: Date) -> some View {
    Group {
      if let w = w {
        let passed = w.resetsAt.map { $0 / 1000 <= now.timeIntervalSince1970 } ?? false
        let left = passed ? 100 : w.left
        HStack {
          Text(name).foregroundColor(.secondary)
          Spacer()
          Text("\(left)% left\(passed ? "" : reset(w.resetsAt, now))").foregroundColor(left <= 5 ? .red : left <= 20 ? .orange : .primary)
        }.font(.footnote)
      }
    }
  }

  var body: some View {
    TimelineView(.periodic(from: .now, by: 60)) { ctx in
      let now = ctx.date
      let limited = account.limitedUntil.map { $0 / 1000 > now.timeIntervalSince1970 } ?? false
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(account.label).fontWeight(.semibold)
          Spacer()
          if account.state == "out" { Text("Signed out").font(.footnote).foregroundColor(.secondary) }
          else if account.state == "in", limited { Text("Limit reached\(reset(account.limitedUntil, now))").font(.footnote).foregroundColor(.red) }
        }
        if account.state == "in" {
          line("5 hours", account.fiveHour, now)
          line("Week", account.week, now)
          if account.fiveHour == nil && account.week == nil { Text("No reading yet").font(.footnote).foregroundColor(.secondary) }
        }
      }
    }
  }
}
