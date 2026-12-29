import BareKit
import Foundation
import Network
import os

// MARK: - Keychain

/// Minimal generic-password keychain wrapper for the key seed and the paired desktop record.
enum Keychain {
  private static let service = "com.savasisisever.agentoffice.remote"

  static func get(_ key: String) -> String? {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                            kSecAttrAccount as String: key, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
    var out: AnyObject?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  static func set(_ value: String, for key: String) {
    remove(key)
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                            kSecAttrAccount as String: key, kSecValueData as String: Data(value.utf8),
                            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    SecItemAdd(q as CFDictionary, nil)
  }

  static func remove(_ key: String) {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
    SecItemDelete(q as CFDictionary)
  }
}

// MARK: - Domain types (what the desktop sends: ctl-view, ctl-event, ctl-hq-status, ctl-reports, sess-items)

struct PairedDesktop: Equatable {
  var pub: String
  var secret: String
  var name: String
  var dict: [String: String] { ["pub": pub, "secret": secret, "name": name] }
  init?(_ d: [String: Any]) {
    guard let pub = d["pub"] as? String, let secret = d["secret"] as? String else { return nil }
    self.pub = pub; self.secret = secret; self.name = d["name"] as? String ?? "Agent Office"
  }
}

struct Project: Identifiable, Equatable {
  let id: String
  var name: String
  var engine: String
  var status: String          // working | idle | approval
  var working: Int
  var sessions: Int
  var attention: String?      // permission | done
  var tool: String?
  var group: String? = nil    // the desktop's group name; nil when ungrouped or an older desktop
  var pin: Int = 0            // cap 'pins': 1-based place in the desktop's pin order; 0 = not pinned
}

/// One row of the HQ "Needs you" strip: a lost or blocked HQ task, or a project waiting for an approval.
struct NeedsItem: Identifiable, Equatable {
  let id: String
  var title: String
  var project: String
  var reason: String      // lost | failed | approval
  var at: Int             // epoch ms, 0 = unknown
  var task: String?       // HQ task id; nil for approvals (answered in the Office tab)
  var canRetry = true     // the Mac listed 'retry' among the row's allowed actions
}

struct HQItem: Identifiable, Equatable {
  let id: String              // the item key
  var kind: String            // user | assistant | error | command | tool | toolDone | note
  var at: Int
  var text: String
  var toolId: String?
}

enum OutStatus { case sending, queued, delivered, rejected }

struct OutMessage: Identifiable, Equatable {
  let id: String
  var text: String
  var at: Date
  var status: OutStatus
  var reason: String?
}

struct Report: Identifiable, Equatable {
  let id: String
  var at: Int
  var project: String
  var title: String
  var summary: String
  var date: Date { Date(timeIntervalSince1970: at > 100_000_000_000 ? Double(at) / 1000 : Double(at)) }
}

struct WorkerItem: Identifiable, Equatable {
  let id: Int
  var aid: String = ""   // the worker's own transcript id (cap 'sess-agent'); empty = unknown
  var name: String
  var desc: String
  var state: String   // running | done | failed
  var at: Int
  var date: Date { Date(timeIntervalSince1970: at > 100_000_000_000 ? Double(at) / 1000 : Double(at)) }
}

struct ProjectSession: Identifiable, Equatable {
  let id: String              // the session id (sid)
  var title: String
  var at: Int
  var running: Bool
  var main: Bool
  var workers: Int = 0         // v3.208 today's worker deliveries of a session that is not open (0 = none)
  var failedWorkers: Int = 0
  var workerList: [WorkerItem] = []
  var canOpen: Bool = true     // v3.209: false = no transcript on the Mac (worker-only row); never opened from the phone
  var today: Bool = false      // a session outside the open tabs whose workers delivered today: never in Recent
  var closed: Bool = false     // cap 'closed-rows': a session the person closed on the Mac (listed under Closed sessions)
  var staff: String = ""       // the team member this session belongs to (a desk); empty for a plain session
  var role: String = ""        // that member's role (small, secondary)
  var sleeping: Bool = false   // a tab the Mac put to sleep: listed under "inactive sessions", opened read-only
  func withWorkers(_ n: Int, failed: Int, list: [[String: Any]] = []) -> ProjectSession {
    var c = self; c.workers = n; c.failedWorkers = failed
    c.workerList = list.enumerated().map { WorkerItem(id: $0.offset, aid: $0.element["aid"] as? String ?? "", name: $0.element["name"] as? String ?? "", desc: $0.element["desc"] as? String ?? "", state: $0.element["state"] as? String ?? "done", at: $0.element["at"] as? Int ?? 0) }
    return c
  }
  var date: Date { Date(timeIntervalSince1970: at > 100_000_000_000 ? Double(at) / 1000 : Double(at)) }
}

struct ProjectDetail: Equatable {
  var sessions: [ProjectSession] = []
  var loaded = false
  var failed = false
  var closedCount: Int? = nil   // v3.209: true count of today's ended workers; nil on older desktops
}

/// An ended worker shown under "Closed sessions".
struct ClosedWorker: Identifiable, Equatable {
  let id: String
  let label: String   // desc if non-empty, else name
  let failed: Bool
  let at: Int
  var sid: String = ""        // the session that ran the worker: tapping the row opens it
  var main: Bool = false
  var title: String = ""
  var canOpen: Bool = false   // the session's transcript is on the Mac
  var aid: String = ""
  /// The stream id of the worker's own transcript ("<session>|<worker>", empty session = the main one); nil when the worker has none.
  var agentSid: String? { aid.isEmpty || !canOpen ? nil : "\(sid)|\(aid)" }
  var date: Date { Date(timeIntervalSince1970: at > 100_000_000_000 ? Double(at) / 1000 : Double(at)) }
}

extension WorkerItem {
  var label: String { desc.isEmpty ? name : desc }
}

extension ProjectDetail {
  /// Ended workers of every row (open, sleeping and closed), newest first.
  var closedWorkers: [ClosedWorker] {
    sessions.flatMap { s in s.workerList.filter { $0.state != "running" }.map { ClosedWorker(id: "\(s.id)#\($0.id)", label: $0.label, failed: $0.state == "failed", at: $0.at, sid: s.id, main: s.main, title: s.title, canOpen: s.canOpen, aid: $0.aid) } }
      .sorted { $0.at > $1.at }
  }
  var closedSessions: [ProjectSession] { sessions.filter { $0.closed }.sorted { $0.at > $1.at } }
  var closedTotal: Int { closedCount ?? (closedWorkers.count + closedSessions.count) }
}

struct AskOption: Equatable, Hashable {
  let key: String
  let label: String
}

/// A pending approval or question on the desktop (ctl-ask).
struct Ask: Identifiable, Equatable {
  let id: String              // askId
  var project: String
  var kind: String            // permission | question | plan
  var tool: String?
  var detail: String?
  var options: [AskOption]
  var at: Int
  var place: String? = nil             // "Project · Desk" the ask comes from
  var questions: [AskQuestion] = []    // every question of an AskUserQuestion (empty for an older desktop)
  var terminal: Bool = false           // a terminal tab's prompt: only a permission can be answered from here
  var allow: Bool = true               // false: deny-only (several dialogs open, a protected path, a mail guard or an unknown command): approve on the Mac
}

/// One option of a question, with the agent's explanation.
struct AskChoice: Equatable {
  let index: Int
  let label: String
  let detail: String
}

/// One question of an AskUserQuestion.
struct AskQuestion: Equatable {
  let index: Int
  let text: String
  let header: String
  let multi: Bool
  let choices: [AskChoice]
}

/// What one open desktop session has streamed so far.
struct Stream: Equatable {
  var items: [HQItem] = []
  var toolResults: [String: Bool] = [:]   // tool id -> failed
  var ended: String?
  var lastSeq = 0
  var received = false
  var olderHead: Int?        // v3.207: the desktop's cursor into this session's older history (nil until the first page)
  var olderDone = false      // no older messages are left (or the desktop cannot page)
  var olderLoading = false
  var prependTick = 0        // +1 for every older page that added items (the screen keeps its scroll position on it)
  var parentFallback = false // the desktop had no transcript for the requested worker and sent the parent session
  var olderCount = 0         // items prepended from older pages: they do not count against the live cap
}

struct SendIssue: Equatable {
  var text: String
  var reason: String
  var fresh: Bool = false
  var voice: Bool = false   // a retry must stay a voice turn
}

private struct PendingAck {
  var op: String              // send | answer | stop | retry
  var project: String
  var text: String?
  var askId: String?
  var fresh: Bool = false
  var voice: Bool = false
  var busyKey: String = ""
  var at = Date()
}

/// One quota window of an account (ctl-accounts-state): % used, % left and when it resets (ms since 1970 on the Mac).
struct QuotaWindow: Equatable {
  let pct: Int
  let left: Int
  let resetsAt: Double?
}

/// One account's quota as the Mac shows it. Names and numbers only: no token, e-mail or folder ever arrives.
struct AccountQuota: Identifiable, Equatable {
  let id: String
  let label: String
  let state: String          // in | out | checking | error
  let fiveHour: QuotaWindow?
  let week: QuotaWindow?
  let limitedUntil: Double?
}

/// One VPN request waiting for a one-time code or password on the Mac (ctl-vpn-state). It never holds the secret.
struct VpnRequest: Identifiable, Equatable {
  let id: String
  let profile: String
  let kind: String          // code | password
  let expiresAt: Double     // ms since 1970 on the Mac
  var isPassword: Bool { kind == "password" }
}

// MARK: - Model

/// Owns the Bare worklet (the P2P link stack) and its IPC: newline-delimited JSON both ways, and turns the
/// desktop's controller messages into observable state for the UI.
@MainActor
final class WorkletModel: ObservableObject {
  @Published private(set) var state = "starting"
  @Published private(set) var paired: PairedDesktop?
  @Published private(set) var pairError: String?
  @Published private(set) var projects: [Project] = []
  @Published private(set) var groups: [ProjectGroup] = []              // desktop group order with colors; empty on an older desktop
  @Published private(set) var hasView = false
  @Published private(set) var awayOn = false                           // Away mode on the Mac (ctl-away-state)
  @Published private(set) var vpnRequests: [VpnRequest] = []          // open VPN code requests on the Mac (ctl-vpn-state)
  @Published private(set) var accounts: [AccountQuota] = []            // account quota on the Mac (ctl-accounts-state)
  @Published private(set) var vpnIssue: String?                        // localized reason the last code was refused
  @Published private(set) var awayIssue: String?                       // localized reason the last Away request was refused
  @Published private(set) var macOutdated = false                       // the Mac has no ctl2: project screens cannot work
  @Published private(set) var hqStatus: String?
  @Published private(set) var delivered = 0
  @Published private(set) var streams: [String: Stream] = [:]          // "hq" or "<project>/<sid>" or "<project>"
  @Published private(set) var details: [String: ProjectDetail] = [:]    // project id -> sessions (ctl-proj)
  @Published private(set) var asks: [String: [Ask]] = [:]               // project id -> pending approvals
  @Published private(set) var queuedSend: [String: String] = [:]       // project id -> text the Mac accepted but still holds in its queue (latest one)
  /// project -> whether the "New message" screen's first (fresh) send was accepted; false again when it is refused or dropped later.
  @Published private(set) var freshStarted: [String: Bool] = [:]
  private var queuedById: [String: (project: String, text: String, fresh: Bool)] = [:]   // ack id -> a queued send, so two sends to one project never clash
  private var waitingAcks: [String: String] = [:]                         // ack id -> project, until the Mac says the queued text was delivered
  @Published private(set) var sendIssue: [String: SendIssue] = [:]      // project id -> the last message that was not accepted
  @Published private(set) var busy: Set<String> = []                    // "send:<project>", "answer:<askId>", "stop:<project>"
  @Published private(set) var outbox: [OutMessage] = []
  @Published private(set) var reports: [Report] = []
  @Published private(set) var reportsLoaded = false
  @Published private(set) var networkUp = true
  @Published private(set) var lines: [String] = []
  @Published private(set) var connectingLong = false   // still "connecting" after 30 s: the UI adds a hint
  private var connectingTask: Task<Void, Never>?
  @Published private(set) var fatalError: String?

  private let logger = Logger(subsystem: "com.savasisisever.agentoffice.remote", category: "worklet")
  private var worklet: Worklet?
  private var ipc: IPC?
  private var pending = Data()
  private var openIds: [String: String] = [:]          // stream key -> the sess-open request id
  private var olderBuf: [String: (rid: String, st: Stream)] = [:]   // stream key -> the frames of the older page being received
  @Published private(set) var newSessionSupported = false   // the desktop advertised cap 'new-session'
  @Published private(set) var newSessionIssue: [String: String] = [:]   // per project: the desktop's refusal reason of the last New session
  @Published private(set) var stopSupported = false    // the desktop advertised cap 'stop-ops'
  @Published private(set) var agentSupported = false   // the desktop advertised cap 'sess-agent' (a worker's own transcript)
  @Published private(set) var teamSupported = false   // the desktop advertised cap 'team' (team mode on): the Team tab is shown
  @Published var machinesSupported = false
  @Published var machines: [LinkedMachine] = []
  @Published var machineSendResult: [String: String] = [:]   // request id -> \"done\" | \"queued\" | rejection reason
  @Published private(set) var team: [TeamMember] = []   // ctl-team answer
  @Published private(set) var avatars: [String: Data] = [:]   // photo sha -> JPEG bytes (ctl-avatar), cached for the app run
  private var avatarAsked = Set<String>()
  @Published private(set) var voiceSupported = false   // the desktop advertised cap 'voice': hands-free conversation
  @Published private(set) var voiceReply: VoiceReply?   // the latest spoken reply (ctl-voice), seq makes equal replies distinct
  private var voiceSeq = 0
  @Published private(set) var membersSupported = false   // the desktop advertised cap 'members' (team picker on the New message screen)
  @Published private(set) var members: [String: [MemberRow]] = [:]   // project id -> members of its team (ctl-members)
  @Published private(set) var closeSupported = false   // the desktop advertised cap 'sess-close-op'
  @Published private(set) var olderSupported = false   // the desktop advertised cap 'sess-older'
  private var wanted: [String: (project: String, sid: String?)] = [:]
  private var attempts: [String: Int] = [:]
  private var pendingAcks: [String: PendingAck] = [:]
  private var lastResumeAt: Date?
  /// Files being uploaded for the message in the composer.
  private var uploadCenters: [String: UploadCenter] = [:]
  /// The composer of each project (or "hq") has its own upload list, so chips never show up in another chat.
  func uploads(for key: String) -> UploadCenter {
    if let c = uploadCenters[key] { return c }
    let c = UploadCenter(transport: { [weak self] in self?.send(["t": "send", "msg": $0]) })
    uploadCenters[key] = c
    return c
  }
  private var visibleProjects: [String: Int] = [:]       // project id -> number of visible screens showing it
  private var pollTask: Task<Void, Never>?
  private var watched: [String: Int] = [:]                // project id -> last ctl-proj request time (ms)
  @Published var board: [NeedsItem] = []
  /// Rows the person dismissed on this phone, kept across launches (newest 200 ids).
  @Published var retryIssue: [String: String] = [:]   // needs-row id -> why the Mac refused its Retry
  @Published var dismissedNeeds: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "dismissedNeeds") ?? [])
  private var dismissedOrder: [String] = UserDefaults.standard.stringArray(forKey: "dismissedNeeds") ?? []
  private func rememberDismissed(_ id: String) {
    dismissedNeeds.insert(id)
    dismissedOrder.removeAll { $0 == id }
    dismissedOrder.append(id)
    if dismissedOrder.count > 200 { dismissedOrder.removeFirst(dismissedOrder.count - 200); dismissedNeeds = Set(dismissedOrder) }
    UserDefaults.standard.set(dismissedOrder, forKey: "dismissedNeeds")
  }
  /// True while the built-in sample office is shown (Try the demo button or the `-uiDemo` launch argument).
  @Published private(set) var isDemo = false
  private var keepTask: Task<Void, Never>?
  private var reportsStamp = 0
  private let monitor = NWPathMonitor()

  var hqItems: [HQItem] { streams["hq"]?.items ?? [] }
  var toolResults: [String: Bool] { streams["hq"]?.toolResults ?? [:] }
  var sessionEnded: String? { streams["hq"]?.ended }
  var isOnline: Bool { state == "online" }
  @Published private(set) var meetingsSupported = false   // the desktop advertised cap 'meetings': the Meetings section of Reports is shown
  var onMeetingFrame: (([String: Any]) -> Void)?
  func sendRawFrame(_ message: [String: Any]) { send(message) }
  var hasPairing: Bool { paired != nil }

  // MARK: lifecycle

  func start() {
    guard worklet == nil else { return }
    monitor.pathUpdateHandler = { [weak self] path in
      let up = path.status == .satisfied
      Task { @MainActor in self?.networkUp = up }
    }
    monitor.start(queue: DispatchQueue(label: "net-monitor"))
    if let demo = UserDefaults.standard.string(forKey: "uiDemo") { isDemo = true; loadDemo(demo); return }
    migrateLegacyStorage()
    if let json = Keychain.get("paired"), let data = json.data(using: .utf8),
       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { paired = PairedDesktop(obj) }
    do {
      let worklet = try Worklet()
      let ipc = try IPC(worklet: worklet)
      try worklet.start("app.bundle")
      self.worklet = worklet
      self.ipc = ipc
      append("worklet started")
      var initMsg: [String: Any] = ["t": "init", "name": UIDeviceName.value]
      if let seed = Keychain.get("seed") { initMsg["seed"] = seed }
      if let paired { initMsg["paired"] = paired.dict }
      send(initMsg)
      Task { [weak self] in
        for await chunk in ipc { self?.receive(chunk) }
        self?.append("IPC closed")
      }
      // launch argument for simulator and UI tests: -pairCode <agentoffice://pair?... URL>
      if paired == nil, let url = UserDefaults.standard.string(forKey: "pairCode"), url.hasPrefix("agentoffice://") {
        Task { [weak self] in try? await Task.sleep(nanoseconds: 800_000_000); self?.connect(url) }
      }
    } catch {
      state = "failed"
      fatalError = "worklet failed to start: \(error)"
      append("worklet failed: \(error)")
    }
  }

  private func migrateLegacyStorage() {
    let d = UserDefaults.standard
    if Keychain.get("seed") == nil, let s = d.string(forKey: "ctlSeed") { Keychain.set(s, for: "seed") }
    if Keychain.get("paired") == nil, let p = d.dictionary(forKey: "ctlPaired"),
       let data = try? JSONSerialization.data(withJSONObject: p), let s = String(data: data, encoding: .utf8) { Keychain.set(s, for: "paired") }
    d.removeObject(forKey: "ctlSeed"); d.removeObject(forKey: "ctlPaired")
  }

  // MARK: commands

  /// Pairs from a scanned `agentoffice://pair?...` link.
  func connect(_ input: String) {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    pairError = nil
    guard text.hasPrefix("agentoffice://") else { pairError = "bad-url"; return }
    send(["t": "pair", "url": text])
  }

  /// Shows the fake sample office. Only offered while unpaired, so nothing real is replaced.
  func enterDemo() {
    guard paired == nil else { return }
    isDemo = true
    pairError = nil
    loadDemo("office")
  }

  /// Leaves the sample office and returns to the pairing screen.
  func exitDemo() {
    guard isDemo else { return }
    isDemo = false
    LastOpened.clear()
    paired = nil
    resetData()
    board = []; macOutdated = false; awayOn = false; awayIssue = nil
    pairError = nil
    state = "unpaired"
    if worklet != nil { send(["t": "forget"]) }
  }

  func cancelPairing() { pairError = nil; send(["t": "forget"]) }

  func unpair() {
    Keychain.remove("paired")
    LastOpened.clear()
    paired = nil
    resetData()
    send(["t": "forget"])
  }

  /// Set by a tapped notification (its projectId); the Office tab opens that project and clears it.
  @Published var openProjectId: String?

  /// Push: the APNs token and the app state go to the desktop over the existing link; the desktop talks to the relay.
  func sendPushToken(_ hex: String) {
    send(["t": "push-token", "token": hex, "env": Self.apsEnvironment()])
  }

  /// The APNs environment the build is signed for: the aps-environment entitlement of the embedded provisioning profile
  /// ("development" = sandbox, "production" = production). Builds without a profile (App Store, TestFlight, simulator)
  /// fall back to the build configuration.
  static func apsEnvironment() -> String {
    if let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
       let data = try? Data(contentsOf: url),
       let start = data.range(of: Data("<?xml".utf8)),
       let end = data.range(of: Data("</plist>".utf8)),
       start.lowerBound < end.upperBound,
       let plist = try? PropertyListSerialization.propertyList(from: data.subdata(in: start.lowerBound..<end.upperBound), options: [], format: nil) as? [String: Any],
       let entitlements = plist["Entitlements"] as? [String: Any],
       let aps = entitlements["aps-environment"] as? String {
      return aps == "production" ? "production" : "sandbox"
    }
    #if DEBUG
    return "sandbox"
    #else
    return "production"
    #endif
  }
  func sendPushOff() { send(["t": "push-off"]) }

  func suspend() {
    guard worklet != nil else { return }
    send(["t": "suspend"])
    worklet?.suspend(linger: 5000)
    append("suspend (linger 5 s)")
  }

  /// After a suspend or a reconnect the 8 s ack timers may never have fired: reject what is overdue and drop busy flags nothing owns.
  func resyncBusy() {
    for id in BusyResync.expired(pendingAcks.map { ($0.key, $0.value.at) }, now: Date(), resumedAt: lastResumeAt) { finish(id, status: "rejected", reason: "offline") }
    for k in BusyResync.orphanKeys(busy: busy, live: Set(pendingAcks.values.map { $0.busyKey })) { busy.remove(k) }
  }

  func resume() {
    guard worklet != nil else { return }
    worklet?.resume()
    send(["t": "resume"])
    lastResumeAt = Date()
    append("resume")
    // Acks held during the suspension arrive right after the worklet resumes: give them a moment to win before expiring anything.
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64((BusyResync.resumeGrace + 0.2) * 1_000_000_000))
      self?.resyncBusy()
    }
  }

  func terminate() {
    keepTask?.cancel()
    ipc?.close()
    worklet?.terminate()
    worklet = nil
    ipc = nil
  }

  /// Types one HQ turn on the paired desktop; its ctl-hq-status answer updates the message.
  func sendHq(_ text: String) {
    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !t.isEmpty else { return }
    let id = "i" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<36 * 36), radix: 36)
    let live = isOnline
    outbox.append(OutMessage(id: id, text: t, at: Date(), status: live ? .sending : .rejected, reason: live ? nil : "offline"))
    if live { send(["t": "send", "msg": ["t": "ctl-hq", "id": id, "text": t]]) }
  }

  /// Needs-you rows: board tasks first, then projects waiting for an approval. Dismissed rows stay hidden on this phone.
  var needsYou: [NeedsItem] {
    let approvals = projects.filter { $0.status == "approval" }.map {
      NeedsItem(id: "a" + $0.id, title: $0.tool ?? "", project: $0.name, reason: "approval", at: 0, task: nil)
    }
    return (board + approvals).filter { !dismissedNeeds.contains($0.id) }
  }

  /// Retry sends the idempotent ctl-retry op: the Mac retries the board task once (a repeat finds it handled). The row is
  /// hidden only when the Mac says done; a refusal is kept in retryIssue (same wording as the desktop card).
  func retryTask(_ item: NeedsItem) {
    guard isOnline, let task = item.task, !busy.contains("retry:\(item.id)") else { return }
    retryIssue[item.id] = nil
    request(PendingAck(op: "retry", project: item.id, askId: task), ["t": "ctl-retry", "task": task], busyKey: "retry:\(item.id)")
  }

  /// The desktop's hq.stage.refused.* wording for a refused retry (an unmapped reason reads as notResumable).
  static func retryRefusal(_ reason: String?) -> String {
    switch reason {
    case "open-cap": return "Too many open tasks on the board. Try again when some have ended."
    case "read-only": return "Agent Office cannot save its state right now, so nothing was sent."
    case "offline", "rate-limited": return "Could not reach the Mac. Try again."
    default: return "This stage can no longer be continued here."
    }
  }

  /// The row label key for a wire state (each state has its own label; an unknown one reads as lost).
  static func needsReason(_ state: String?) -> String {
    switch state {
    case "needs-approval": return "approval"
    case "awaiting-consent", "blocked", "expired", "rejected", "failed", "lost": return state ?? "lost"
    default: return "lost"
    }
  }

  func dismissNeeds(_ item: NeedsItem) { rememberDismissed(item.id) }

  func retry(_ id: String) {
    guard let i = outbox.firstIndex(where: { $0.id == id }) else { return }
    let text = outbox[i].text
    outbox.remove(at: i)
    sendHq(text)
  }

  func discard(_ id: String) { outbox.removeAll { $0.id == id } }

  /// Asks the desktop to send its current project list again (it only pushes on change, so a missed push leaves it stale).
  func refreshOffice() {
    guard isOnline, !isDemo else { return }
    send(["t": "refresh"])
  }

  func requestReports() {
    let id = "r" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36)
    send(["t": "send", "msg": ["t": "ctl-reports", "id": id, "limit": 20]])
  }

  /// v3.181 asks the Mac for the HQ tasks waiting on the user (wire `ctl-board`, cap ctl3; an older Mac is never sent it).
  func requestBoard() {
    guard isOnline, !isDemo else { return }
    let id = "b" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36)
    send(["t": "send", "msg": ["t": "ctl-board", "id": id, "limit": 20]])
  }

  /// Pull-to-refresh for the reports: asks again and waits (up to 4 s) for the answer.
  func refreshReports() async {
    guard isOnline else { return }
    let before = reportsStamp
    requestReports()
    requestBoard()
    for _ in 0..<40 { if reportsStamp != before { break }; try? await Task.sleep(nanoseconds: 100_000_000) }
  }

  // MARK: sessions (the HQ chat and project sessions share one mechanism)

  static func streamKey(_ project: String, _ sid: String?) -> String { sid.map { "\(project)/\($0)" } ?? project }

  private func newId(_ prefix: String) -> String {
    prefix + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<36 * 36), radix: 36)
  }

  /// A screen needs this session live: opens it now (or when the link is back) and re-opens it if the desktop ends it.
  func watch(_ project: String, sid: String? = nil) {
    let key = Self.streamKey(project, sid)
    wanted[key] = (project, sid)
    attempts[key] = 0
    if isOnline && openIds[key] == nil { open(key) }
    startKeeping()
  }

  /// The screen is gone: closes the session on the desktop.
  func unwatch(_ project: String, sid: String? = nil) {
    let key = Self.streamKey(project, sid)
    wanted[key] = nil
    if let id = openIds.removeValue(forKey: key) { send(["t": "send", "msg": ["t": "sess-close", "id": id]]) }
    if key != "hq" && !isDemo { streams[key] = nil }
  }

  /// v3.207: asks the desktop for the next page of messages older than what this screen shows; the reply is a sess-older-items page.
  func loadOlder(_ project: String, sid: String? = nil) {
    let key = Self.streamKey(project, sid)
    guard !isDemo, isOnline, olderSupported, let id = openIds[key], var st = streams[key], !st.olderLoading, !st.olderDone, let first = st.items.first else { return }
    let rid = newId("o")
    st.olderLoading = true
    streams[key] = st
    olderBuf[key] = (rid, Stream())
    var msg: [String: Any] = ["t": "sess-older", "id": id, "rid": rid]
    if let head = st.olderHead { msg["head"] = head } else { msg["before"] = first.id }
    send(["t": "send", "msg": msg])
    Task { [weak self] in   // a lost reply must not leave the button spinning
      try? await Task.sleep(nanoseconds: 25_000_000_000)
      guard let self, self.olderBuf[key]?.rid == rid else { return }
      self.olderBuf[key] = nil
      self.streams[key]?.olderLoading = false
    }
  }

  private func open(_ key: String) {
    guard !isDemo, isOnline, let w = wanted[key] else { return }
    let id = newId("s")
    openIds[key] = id
    streams[key, default: Stream()].ended = nil
    var msg: [String: Any] = ["t": "sess-open", "id": id, "project": w.project]
    if let sid = w.sid {
      // a worker stream is "<session>|<worker>": the worker id goes in its own field; an older Mac gets the parent session
      let parts = sid.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
      if !parts[0].isEmpty { msg["sid"] = parts[0] }
      if parts.count > 1 && agentSupported { msg["agent"] = parts[1] }
    }
    send(["t": "send", "msg": msg])
  }

  /// Re-opens a session the desktop ended (HQ has no transcript until its first turn), with a growing delay.
  private func scheduleReopen(_ key: String) {
    guard wanted[key] != nil else { return }
    let n = attempts[key, default: 0]
    attempts[key] = n + 1
    let delay = UInt64(min(2 << min(n, 4), 30)) * 1_000_000_000
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: delay)
      guard let self, self.wanted[key] != nil, self.openIds[key] == nil else { return }
      if self.isOnline { self.open(key) } else { self.scheduleReopen(key) }
    }
  }

  private func startKeeping() {
    guard keepTask == nil, !isDemo else { return }
    keepTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 30_000_000_000)
        guard let self, !Task.isCancelled, self.isOnline else { continue }
        for id in self.openIds.values { self.send(["t": "send", "msg": ["t": "sess-keep", "id": id]]) }
      }
    }
  }

  private func onOnline() {
    openIds = [:]
    for key in wanted.keys { attempts[key] = 0; open(key) }
    watch("hq")
    requestReports()
    requestBoard()
    for p in watched.keys { requestProject(p) }
  }

  // MARK: project screen, sending, approving, stopping

  func requestProject(_ project: String) {
    guard isOnline else { return }
    watched[project] = Int(Date().timeIntervalSince1970 * 1000)
    send(["t": "send", "msg": ["t": "ctl-proj", "id": newId("j"), "project": project]])
  }

  /// Fallback while a project screen is visible: the Mac pushes status changes, this only catches a missed push.
  /// One poller for the whole app (the project screen and its session screen both report visibility), so the desktop's shared
  /// rate limiter sees at most one ctl-proj per visible project every 5 s.
  func projectVisible(_ project: String, _ visible: Bool) {
    let n = (visibleProjects[project] ?? 0) + (visible ? 1 : -1)
    if n > 0 { visibleProjects[project] = n } else { visibleProjects.removeValue(forKey: project) }
    if visibleProjects.isEmpty { pollTask?.cancel(); pollTask = nil; return }
    guard pollTask == nil else { return }
    pollTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 5_000_000_000)
        if Task.isCancelled { break }
        guard let self else { return }
        for p in self.visibleProjects.keys { self.requestProject(p) }
      }
    }
  }

  func refreshProject(_ project: String) async {
    guard isOnline else { return }
    requestProject(project)
    try? await Task.sleep(nanoseconds: 700_000_000)
  }

  /// Asks who can start a new session in this project (cap 'members'); the answer fills `members`.
  func requestMembers(_ project: String) {
    guard isOnline, membersSupported else { return }
    send(["t": "send", "msg": ["t": "ctl-members", "id": newId("m"), "project": project]])
  }

  /// Asks for the team list (cap 'team'); the answer fills `team`.
  func requestMachines() {
    guard machinesSupported else { return }
    send(["t": "send", "msg": ["t": "ctl-machines", "id": newId("m")]])
  }

  /// Sends one task to a project of a linked machine; returns the id `machineSendResult` answers under.
  func sendToMachine(_ machine: String, project: String, text: String) -> String {
    let id = newId("ms")
    send(["t": "send", "msg": ["t": "ctl-machine-send", "id": id, "machine": machine, "project": project, "text": text]])
    return id
  }

  func requestTeam() {
    guard isOnline, teamSupported else { return }
    send(["t": "send", "msg": ["t": "ctl-team", "id": newId("t")]])
  }

  /// Fetches a photo avatar once per sha (cap 'team').
  func requestAvatar(_ hash: String) {
    guard isOnline, teamSupported, avatars[hash] == nil, TeamAvatar.isHash(hash), avatarAsked.insert(hash).inserted else { return }
    send(["t": "send", "msg": ["t": "ctl-avatar", "id": newId("a"), "hash": hash]])
  }

  func sendToProject(_ project: String, _ text: String, fresh: Bool = false, attachments: [String] = [], sid: String? = nil, member: String? = nil, voice: Bool = false, turn: String? = nil) {
    var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if t.isEmpty && !attachments.isEmpty { t = String(localized: "See the attached file.") }   // the desktop refuses an empty text
    guard !t.isEmpty else { return }
    guard isOnline else { sendIssue[project] = SendIssue(text: t, reason: "offline", fresh: fresh, voice: voice); return }
    sendIssue[project] = nil
    var body: [String: Any] = ["t": "ctl-send", "project": project, "text": t]
    if !attachments.isEmpty { body["attachments"] = attachments }
    if let sid, !fresh { body["sid"] = sid }   // the open session this message is for
    if fresh, let member, attachments.isEmpty, membersSupported { body["member"] = member }   // started as this team member; absent = "Me"
    if voice { body["voice"] = true; if let turn { body["vturn"] = turn } }   // cap 'voice': the Mac sends the spoken reply back as ctl-voice
    if fresh { body["fresh"] = true }   // the "New message to this project" card: start a new session, not the main one
    request(PendingAck(op: "send", project: project, text: t, fresh: fresh, voice: voice), body, busyKey: "send:\(project)")
  }

  func resetFreshStarted(_ project: String) { freshStarted[project] = nil }
  func retrySend(_ project: String) { if let i = sendIssue[project] { sendToProject(project, i.text, fresh: i.fresh, voice: i.voice) } }
  func dismissIssue(_ project: String) { sendIssue[project] = nil }

  func answer(_ ask: Ask, _ answer: [String: Any]) {
    guard isOnline else { return }
    request(PendingAck(op: "answer", project: ask.project, askId: ask.id), ["t": "ctl-answer", "project": ask.project, "askId": ask.id, "answer": answer], busyKey: "answer:\(ask.id)")
  }

  /// Asks of a project screen: its own plus those of its desk tabs (their ids are "<project>:<n>").
  func asksFor(_ project: String) -> [Ask] {
    (asks[project] ?? []) + asks.filter { $0.key.hasPrefix(project + ":") }.sorted { $0.key < $1.key }.flatMap { $0.value }
  }

  func stop(_ project: String) {
    guard isOnline else { return }
    request(PendingAck(op: "stop", project: project), ["t": "ctl-stop", "project": project], busyKey: "stop:\(project)")
  }

  /// Opens a new empty session tab in one project, like the desktop "+" (cap new-session). The project's sessions refresh on the ack.
  func newSession(_ project: String) {
    guard isOnline, newSessionSupported, !busy.contains("new-session:\(project)") else { return }
    newSessionIssue[project] = nil
    request(PendingAck(op: "new-session", project: project), ["t": "ctl-new-session", "project": project], busyKey: "new-session:\(project)")
  }

  /// Stops one running session (cap stop-ops).
  func stopTask(_ project: String, _ task: String) {
    guard isOnline, stopSupported, !busy.contains("stop-task:\(task)") else { return }
    request(PendingAck(op: "stop-task", project: project), ["t": "ctl-stop-task", "project": project, "task": task], busyKey: "stop-task:\(task)")
  }

  /// Stops everything running in one project (cap stop-ops).
  func stopAll(_ project: String) {
    guard isOnline, stopSupported, !busy.contains("stop-all:\(project)") else { return }
    request(PendingAck(op: "stop-all", project: project), ["t": "ctl-stop-all", "project": project], busyKey: "stop-all:\(project)")
  }

  /// Closes one non-running session on the Mac (cap sess-close-op); the project list is asked again when the Mac answers.
  func closeSession(_ project: String, _ sid: String) {
    guard isOnline, closeSupported, !busy.contains("close:\(project)") else { return }
    request(PendingAck(op: "close", project: project), ["t": "ctl-close", "project": project, "sid": sid], busyKey: "close:\(project)")
  }

  /// Away mode: black out and lock the Mac (on) or unlock it again (off). The real state arrives as ctl-away-state.
  func setAway(_ on: Bool) {
    guard isOnline, !busy.contains("away") else { return }
    awayIssue = nil
    request(PendingAck(op: "away", project: ""), ["t": "ctl-away", "on": on], busyKey: "away")
  }

  /// Sends the one-time code (or password) for a VPN request. The secret goes only into this one message: it is not
  /// stored, logged or kept in any state, and the caller clears its field right after.
  func submitVpnCode(_ req: VpnRequest, code: String) {
    guard isOnline, !code.isEmpty, !busy.contains("vpn:\(req.id)") else { return }
    vpnIssue = nil
    request(PendingAck(op: "vpn-code", project: req.id), ["t": "ctl-vpn-code", "req": req.id, "code": code], busyKey: "vpn:\(req.id)")
  }

  /// Dismisses a VPN request on the Mac too.
  func cancelVpn(_ req: VpnRequest) {
    guard isOnline else { return }
    request(PendingAck(op: "vpn-cancel", project: req.id), ["t": "ctl-vpn-cancel", "req": req.id], busyKey: "vpn:\(req.id)")
  }

  static func vpnRefusal(_ reason: String?) -> String {
    switch reason {
    case "request-gone": return String(localized: "This request is no longer open on the Mac")
    case "rate-limited": return String(localized: "Too many requests, slow down")
    case "offline": return String(localized: "Could not reach the Mac. Try again.")
    default: return String(localized: "The code was not accepted")
    }
  }

  static func awayRefusal(_ reason: String?) -> String {
    switch reason {
    case "no-unlock": return String(localized: "Touch ID or a PIN is not set up on this Mac")
    case "rate-limited": return String(localized: "Too many requests, slow down")
    case "not-allowed": return String(localized: "This phone is not allowed to do that")
    case "offline": return String(localized: "Could not reach the Mac. Try again.")
    default: return String(localized: "Away mode could not be changed")
    }
  }

  private func request(_ ack: PendingAck, _ body: [String: Any], busyKey: String) {
    let id = newId("a")
    var msg = body
    msg["id"] = id
    var ack = ack
    ack.busyKey = busyKey
    pendingAcks[id] = ack
    busy.insert(busyKey)
    send(["t": "send", "msg": msg])
    Task { [weak self] in   // no ack in 8 s: the link dropped it
      try? await Task.sleep(nanoseconds: 8_000_000_000)
      self?.finish(id, status: "rejected", reason: "offline")
    }
  }

  private func finish(_ id: String, status: String, reason: String?) {
    guard let a = pendingAcks.removeValue(forKey: id) else { return }
    switch a.op {
    case "send":
      busy.remove("send:\(a.project)")
      // A send always goes to the project's main tab, which may have just been started: its session is followed with no
      // sid and a main stream the desktop ended (no session yet) is opened again now, not after the backoff.
      if status == "queued", wanted[a.project] != nil {
        attempts[a.project] = 0
        if streams[a.project]?.ended != nil && openIds[a.project] == nil { open(a.project) }
      }
      if a.fresh { freshStarted[a.project] = status != "rejected" }
      if status == "rejected" { sendIssue[a.project] = SendIssue(text: a.text ?? "", reason: reason ?? "failed", fresh: a.fresh, voice: a.voice) }
    case "answer":
      if let askId = a.askId {
        busy.remove("answer:\(askId)")
        if status == "done" || reason == "stale" { removeAsk(a.project, askId) }
      }
    case "retry":
      busy.remove("retry:\(a.project)")
      if status == "rejected" { retryIssue[a.project] = WorkletModel.retryRefusal(reason) } else { rememberDismissed(a.project) }
    case "vpn-code", "vpn-cancel":
      busy.remove("vpn:\(a.project)")
      vpnIssue = status == "rejected" && a.op == "vpn-code" ? WorkletModel.vpnRefusal(reason) : nil
      if status != "rejected" { vpnRequests.removeAll { $0.id == a.project } }
    case "stop-task", "stop-all":
      busy = busy.filter { !$0.hasPrefix("stop-task:") && $0 != "stop-all:\(a.project)" }
      if isDemo { return }
      requestProject(a.project)
    case "new-session":
      busy.remove("new-session:\(a.project)")
      newSessionIssue[a.project] = status == "rejected" ? (reason ?? "failed") : nil
      if isDemo { return }
      requestProject(a.project)   // the ack carries no session id: refresh, the new tab shows as a session
      if status != "rejected" {
        // a fresh tab may have no session id yet (no prompt): look again a little later
        let project = a.project
        Task { [weak self] in
          for delay: UInt64 in [2_000_000_000, 3_000_000_000] {
            try? await Task.sleep(nanoseconds: delay)
            guard let self, self.isOnline else { return }
            self.requestProject(project)
          }
        }
      }
    case "close":
      busy.remove("close:\(a.project)")
      if isDemo, status != "rejected" { return }
      requestProject(a.project)
    case "away":
      busy.remove("away")
      awayIssue = status == "rejected" ? WorkletModel.awayRefusal(reason) : nil
    default: busy.remove("stop:\(a.project)")
    }
  }

  private func removeAsk(_ project: String, _ askId: String) {
    asks[project]?.removeAll { $0.id == askId }
    if asks[project]?.isEmpty == true { asks[project] = nil }
  }

  // MARK: IPC

  private func send(_ message: [String: Any]) {
    guard let ipc, var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(0x0A)
    Task { try? await ipc.write(data) }
  }

  private func receive(_ chunk: Data) {
    if isDemo { return }   // the sample office never mixes with live worklet state
    pending.append(chunk)
    while let nl = pending.firstIndex(of: 0x0A) {
      let line = pending[pending.startIndex..<nl]
      pending.removeSubrange(pending.startIndex...nl)
      guard let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let t = obj["t"] as? String else { continue }
      handle(t, obj)
    }
  }

  private func handle(_ t: String, _ obj: [String: Any]) {
    switch t {
    case "log":
      let line = obj["line"] as? String ?? ""
      if line.hasPrefix("pair failed: ") {
        let code = String(line.dropFirst("pair failed: ".count))
        if code != "cancelled" && code != "destroyed" { pairError = code }
      }
      append(line)
    case "status": setState(obj["state"] as? String ?? state)
    case "fatal":
      let text = obj["error"] as? String ?? "unknown error"
      state = "failed"; fatalError = text; append("FATAL \(text)")
    case "ready": if let seed = obj["seed"] as? String { Keychain.set(seed, for: "seed") }
    case "paired":
      if let p = obj["paired"] as? [String: Any], let desk = PairedDesktop(p),
         let data = try? JSONSerialization.data(withJSONObject: desk.dict), let json = String(data: data, encoding: .utf8) {
        Keychain.set(json, for: "paired")
        paired = desk
        pairError = nil
        append("paired with \(desk.name)")
      }
    case "recv": if let msg = obj["msg"] as? [String: Any] { handleRecv(msg) }
    default: break
    }
  }

  private func setState(_ s: String) {
    let was = state
    state = s
    if s == "online" && was != "online" { resyncBusy(); refreshOffice() }   // reconnected: re-sync busy flags and project status from the Mac
    if s == "pairing" { pairError = nil }
    if s == "connecting" {
      if was != "connecting" {
        connectingTask?.cancel()
        connectingTask = Task { [weak self] in
          try? await Task.sleep(nanoseconds: 30_000_000_000)
          if !Task.isCancelled { self?.connectingLong = (self?.state == "connecting") }
        }
      }
    } else {
      connectingTask?.cancel(); connectingTask = nil
      connectingLong = false
    }
    if s == "online" && was != "online" { onOnline() }
    if s == "unpaired" && paired != nil && was != "pairing" { /* the worklet restarted without a pairing: keep the stored one */ }
  }

  private func handleRecv(_ msg: [String: Any]) {
    guard let t = msg["t"] as? String else { return }
    if t.hasPrefix("meet-") { onMeetingFrame?(msg); return }
    switch t {
    case "ctl-view":
      guard let view = msg["view"] as? [String: Any] else { return }
      projects = (view["projects"] as? [[String: Any]] ?? []).compactMap(Self.project)
      groups = (view["groups"] as? [[String: Any]] ?? []).compactMap { g in
        guard let n = g["name"] as? String, !n.isEmpty else { return nil }
        return ProjectGroup(name: n, color: g["color"] as? String ?? "")
      }
      hqStatus = (view["hq"] as? [String: Any])?["status"] as? String
      delivered = view["delivered"] as? Int ?? 0
      if let n = view["name"] as? String, var p = paired, p.name != n { p.name = n; paired = p }
      hasView = true
    case "mac-outdated":
      macOutdated = true
    case "ctl-event":
      guard let e = msg["event"] as? [String: Any], let pid = e["project"] as? String, let status = e["status"] as? String else { return }
      if pid == "hq" { hqStatus = status; return }
      if let i = projects.firstIndex(where: { $0.id == pid }) {
        projects[i].status = status
        projects[i].attention = e["attention"] as? String
      }
      let now = Int(Date().timeIntervalSince1970 * 1000)
      if let last = watched[pid], now - last > 1500 { requestProject(pid) }
    case "ctl-hq-status":
      guard let id = msg["id"] as? String, let i = outbox.firstIndex(where: { $0.id == id }) else { return }
      switch msg["status"] as? String {
      case "queued":
        outbox[i].status = .queued
        if streams["hq"]?.ended != nil { attempts["hq"] = 0; if openIds["hq"] == nil { open("hq") } }   // the first turn creates HQ's transcript
      case "delivered":
        outbox[i].status = .delivered
        Task { [weak self] in try? await Task.sleep(nanoseconds: 3_000_000_000); self?.discard(id) }
      default: outbox[i].status = .rejected; outbox[i].reason = msg["reason"] as? String ?? "failed"
      }
    case "ctl-board":
      // v3.181 wire `ctl-board` (cap ctl3): one row per HQ task waiting on the user.
      guard let list = msg["items"] as? [[String: Any]] else { return }
      if msg["limited"] as? Bool == true { return }   // the desktop rate-limited this ask: keep the previous list
      board = list.compactMap { r in
        guard let task = r["task"] as? String else { return nil }
        return NeedsItem(id: "t" + task, title: r["title"] as? String ?? task, project: r["project"] as? String ?? "",
                         reason: Self.needsReason(r["state"] as? String), at: r["at"] as? Int ?? 0, task: task,
                         canRetry: (r["actions"] as? [String])?.contains("retry") ?? true)
      }
    case "ctl-reports":
      guard let list = msg["reports"] as? [[String: Any]] else { return }
      reports = list.compactMap { r in
        guard let id = r["id"] as? String else { return nil }
        return Report(id: id, at: r["at"] as? Int ?? 0, project: r["project"] as? String ?? "", title: r["title"] as? String ?? "", summary: r["summary"] as? String ?? "")
      }.sorted { $0.at > $1.at }
      reportsLoaded = true
      reportsStamp += 1
    case "sess-items":
      guard let id = msg["id"] as? String, let key = openIds.first(where: { $0.value == id })?.key,
            let items = msg["items"] as? [[String: Any]] else { return }
      var st = streams[key] ?? Stream()
      let seq = msg["seq"] as? Int ?? 0
      if msg["reset"] as? Bool == true { st.items = []; st.toolResults = [:]; st.olderHead = nil; st.olderDone = false; st.olderLoading = false; st.olderCount = 0; st.parentFallback = false; olderBuf[key] = nil }
      else if seq > st.lastSeq + 1 && st.received { openIds[key] = nil; olderBuf[key] = nil; st.olderLoading = false; streams[key] = st; open(key); return }   // missed a batch: start over
      st.lastSeq = seq; st.received = true; st.ended = nil
      if msg["agent"] as? Bool == false { st.parentFallback = true }
      attempts[key] = 0
      for it in items { Self.apply(it, to: &st) }
      let cap = 400 + st.olderCount   // loaded older pages do not count against the live cap
      if st.items.count > cap {
        let extra = st.items.count - cap
        st.items.removeFirst(extra)
        if st.olderCount > 0 { st.olderCount = max(0, st.olderCount - extra); st.olderHead = nil; st.olderDone = false }   // older items were trimmed: the next page is derived from the oldest one left, so they can be fetched again
      }
      streams[key] = st
    case "sess-older-items":
      guard let id = msg["id"] as? String, let rid = msg["rid"] as? String, let key = openIds.first(where: { $0.value == id })?.key,
            var buf = olderBuf[key], buf.rid == rid, var st = streams[key], let items = msg["items"] as? [[String: Any]] else { return }
      for it in items { Self.apply(it, to: &buf.st) }
      olderBuf[key] = buf
      guard msg["last"] as? Bool == true else { return }
      olderBuf[key] = nil
      let have = Set(st.items.map { $0.id })
      let fresh = buf.st.items.filter { !have.contains($0.id) }
      st.items.insert(contentsOf: fresh, at: 0)
      st.olderCount += fresh.count
      if !fresh.isEmpty { st.prependTick += 1 }
      for (k, v) in buf.st.toolResults where st.toolResults[k] == nil { st.toolResults[k] = v }
      if let reason = msg["reason"] as? String {   // refused: nothing was paged, so no cursor or done flag is taken from the reply
        if reason == "outdated" { st.olderDone = true }
      } else if msg["done"] as? Bool == true {
        st.olderDone = true
      } else if let head = msg["head"] as? Int, head > 0 {
        st.olderHead = head
      } else {   // head 0 and not done: the page was cut to fit; the next request names the oldest item again (empty: stop, so a tap cannot loop)
        st.olderHead = nil
        if fresh.isEmpty { st.olderDone = true }
      }
      st.olderLoading = false
      streams[key] = st
    case "peer-caps":
      meetingsSupported = (msg["caps"] as? [String] ?? []).contains("meetings")
      olderSupported = (msg["caps"] as? [String] ?? []).contains("sess-older")
      closeSupported = (msg["caps"] as? [String] ?? []).contains("sess-close-op")
      stopSupported = (msg["caps"] as? [String] ?? []).contains("stop-ops")
      newSessionSupported = (msg["caps"] as? [String] ?? []).contains("new-session")
      agentSupported = (msg["caps"] as? [String] ?? []).contains("sess-agent")
      membersSupported = (msg["caps"] as? [String] ?? []).contains("members")
      voiceSupported = (msg["caps"] as? [String] ?? []).contains("voice")
      machinesSupported = (msg["caps"] as? [String] ?? []).contains("machines")
      if machinesSupported { requestMachines() } else { machines = [] }
      teamSupported = TeamIds.isAvailable(caps: msg["caps"] as? [String] ?? [])
      if teamSupported { requestTeam() } else { team = [] }
    case "ctl-machines":
      if msg["machines"] != nil { machines = LinkedMachine.decode(msg["machines"]) }
    case "ctl-team":
      if msg["members"] != nil { team = TeamMember.decode(msg["members"]) }
    case "ctl-avatar":
      if let h = msg["hash"] as? String, let b64 = msg["data"] as? String, let d = Data(base64Encoded: b64) { avatars[h] = d }
      else if let h = msg["hash"] as? String { avatarAsked.remove(h) }
    case "sess-end":
      guard let id = msg["id"] as? String, let key = openIds.first(where: { $0.value == id })?.key else { return }
      openIds[key] = nil
      olderBuf[key] = nil
      streams[key, default: Stream()].olderLoading = false
      streams[key, default: Stream()].ended = msg["reason"] as? String ?? "ended"
      streams[key]?.received = false
      scheduleReopen(key)
    case "ctl-members":
      if let project = msg["project"] as? String { members[project] = MemberRow.decode(msg["members"]) }
    case "ctl-proj":
      macOutdated = false
      guard let project = msg["project"] as? String else { return }
      if msg["error"] != nil || msg["proj"] == nil {
        details[project, default: ProjectDetail()].failed = !(details[project]?.loaded ?? false)
        return
      }
      let proj = msg["proj"] as? [String: Any] ?? [:]
      if let st = proj["status"] as? String, let i = projects.firstIndex(where: { $0.id == project }) {   // the reply carries the current status too
        projects[i].status = st
        projects[i].attention = proj["attention"] as? String
      }
      let list = (proj["sessions"] as? [[String: Any]] ?? []).compactMap { d -> ProjectSession? in
        guard let sid = d["sid"] as? String else { return nil }
        return ProjectSession(id: sid, title: d["title"] as? String ?? "", at: d["at"] as? Int ?? 0, running: d["running"] as? Bool ?? false, main: d["main"] as? Bool ?? false, canOpen: d["canOpen"] as? Bool ?? true, today: d["today"] as? Bool ?? false, closed: d["closed"] as? Bool ?? false, staff: d["staff"] as? String ?? "", role: d["role"] as? String ?? "", sleeping: d["sleeping"] as? Bool ?? false)
          .withWorkers(d["workers"] as? Int ?? 0, failed: d["failed"] as? Int ?? 0, list: d["list"] as? [[String: Any]] ?? [])
      }
      // a session id is one row: a repeated id (two tabs resolving to one session) would show one title twice and break the list's identity
      var seenSids = Set<String>()
      let uniqueList = list.filter { seenSids.insert($0.id).inserted }
      details[project] = ProjectDetail(sessions: uniqueList, loaded: true, failed: false, closedCount: (msg["closedCount"] as? Int) ?? (proj["closedCount"] as? Int))
      let pending = (proj["pending"] as? [[String: Any]] ?? []).compactMap { Self.ask($0, project: project) }
      if pending.isEmpty { asks[project] = nil } else { asks[project] = pending }
    case "ctl-ask":
      guard let project = msg["project"] as? String, let d = msg["ask"] as? [String: Any], let a = Self.ask(d, project: project) else { return }
      var list = asks[project] ?? []
      if let i = list.firstIndex(where: { $0.id == a.id }) { list[i] = a } else { list.append(a) }
      asks[project] = list
    case "ctl-ask-clear":
      if let project = msg["project"] as? String, let askId = msg["askId"] as? String { removeAsk(project, askId) }
    case "ctl-vpn-state":
      let list = (msg["reqs"] as? [[String: Any]] ?? []).compactMap { r -> VpnRequest? in
        guard let id = r["id"] as? String, let profile = r["profile"] as? String, let kind = r["kind"] as? String,
              let at = r["expiresAt"] as? Double else { return nil }
        return VpnRequest(id: id, profile: profile, kind: kind, expiresAt: at)
      }
      vpnRequests = list
      if list.isEmpty { vpnIssue = nil }
    case "ctl-accounts-state":
      func win(_ v: Any?) -> QuotaWindow? {
        guard let w = v as? [String: Any], let p = w["pct"] as? Int, let l = w["left"] as? Int else { return nil }
        return QuotaWindow(pct: p, left: l, resetsAt: w["resetsAt"] as? Double)
      }
      accounts = (msg["accounts"] as? [[String: Any]] ?? []).compactMap { r -> AccountQuota? in
        guard let id = r["id"] as? String, let label = r["label"] as? String, let state = r["state"] as? String else { return nil }
        return AccountQuota(id: id, label: label, state: state, fiveHour: win(r["fiveHour"]), week: win(r["week"]), limitedUntil: r["limitedUntil"] as? Double)
      }
    case "ctl-away-state":
      awayOn = msg["on"] as? Bool ?? false
    case "ctl-voice":
      if let project = msg["project"] as? String, let say = msg["say"] as? String { voiceSeq += 1; voiceReply = VoiceReply(seq: voiceSeq, project: project, say: say, turn: msg["turn"] as? String) }
    case "ctl-ack":
      guard let id = msg["id"] as? String else { break }
      if msg["op"] as? String == "machine-send", let status = msg["status"] as? String { machineSendResult[id] = status == "rejected" ? (msg["reason"] as? String ?? "failed") : status; break }
      if msg["op"] as? String == "attach" { uploadCenters.values.first { $0.owns(id) }?.ack(id, status: msg["status"] as? String ?? "rejected", reason: msg["reason"] as? String); break }
      let status = msg["status"] as? String ?? "rejected"
      // A text the Mac queued gets a second ack when it is delivered (done) or dropped later (rejected).
      if let project = waitingAcks.removeValue(forKey: id) {
        let gone = queuedById.removeValue(forKey: id)
        let text = gone?.text
        if status == "rejected", gone?.fresh == true { freshStarted[project] = false }   // the queued new-session message was dropped: the next send is fresh again
        if let latest = Array(queuedById.values).last(where: { $0.project == project }) { queuedSend[project] = latest.text } else { queuedSend[project] = nil }
        if status == "rejected" { sendIssue[project] = SendIssue(text: text ?? "", reason: msg["reason"] as? String ?? "failed") }
        break
      }
      if status == "queued", msg["waiting"] as? Bool == true, let a = pendingAcks[id], a.op == "send", let t = a.text {
        waitingAcks[id] = a.project
        queuedById[id] = (project: a.project, text: t, fresh: a.fresh)
        queuedSend[a.project] = t
      }
      finish(id, status: status, reason: msg["reason"] as? String)
    default: break
    }
  }

  private static func apply(_ it: [String: Any], to st: inout Stream) {
    guard let kind = it["kind"] as? String, let key = it["key"] as? String else { return }
    if kind == "toolDone" { if let id = it["id"] as? String { st.toolResults[id] = it["error"] as? Bool ?? false }; return }
    var text = it["text"] as? String ?? ""
    if kind == "tool" { text = (it["name"] as? String ?? "tool") + ((it["detail"] as? String).map { " \($0)" } ?? "") }
    if kind == "note" { text = it["note"] as? String ?? "" }
    let item = HQItem(id: key, kind: kind, at: it["at"] as? Int ?? 0, text: text, toolId: it["id"] as? String)
    if let i = st.items.firstIndex(where: { $0.id == key }) { st.items[i] = item } else { st.items.append(item) }
  }

  private static func ask(_ d: [String: Any], project: String) -> Ask? {
    guard let id = d["askId"] as? String else { return nil }
    let opts = (d["options"] as? [[String: Any]] ?? []).compactMap { o -> AskOption? in
      guard let k = o["key"] as? String else { return nil }
      return AskOption(key: k, label: o["label"] as? String ?? k)
    }
    let questions = (d["questions"] as? [[String: Any]] ?? []).enumerated().compactMap { (qi, q) -> AskQuestion? in
      guard let text = q["q"] as? String else { return nil }
      let choices = (q["options"] as? [[String: Any]] ?? []).enumerated().compactMap { (oi, o) -> AskChoice? in
        guard let label = o["label"] as? String else { return nil }
        return AskChoice(index: o["i"] as? Int ?? oi, label: label, detail: o["desc"] as? String ?? "")
      }
      return AskQuestion(index: q["i"] as? Int ?? qi, text: text, header: q["header"] as? String ?? "", multi: q["multi"] as? Bool ?? false, choices: choices)
    }
    return Ask(id: id, project: project, kind: d["kind"] as? String ?? "permission", tool: d["tool"] as? String, detail: d["detail"] as? String, options: opts, at: d["at"] as? Int ?? 0, place: d["where"] as? String, questions: questions, terminal: d["terminal"] as? Bool ?? false, allow: d["allow"] as? Bool ?? true)
  }

  private static func project(_ p: [String: Any]) -> Project? {
    guard let id = p["id"] as? String, let status = p["status"] as? String else { return nil }
    return Project(id: id, name: p["name"] as? String ?? "?", engine: p["engine"] as? String ?? "claude", status: status,
                   working: p["working"] as? Int ?? 0, sessions: p["sessions"] as? Int ?? 0,
                   attention: p["attention"] as? String, tool: p["tool"] as? String, group: p["group"] as? String, pin: p["pin"] as? Int ?? 0)
  }

  private func resetData() {
    projects = []; groups = []; hasView = false; hqStatus = nil; delivered = 0; streams = [:]; details = [:]; asks = [:]; sendIssue = [:]; queuedSend = [:]; queuedById = [:]; waitingAcks = [:]; busy = []
    vpnRequests = []; vpnIssue = nil; accounts = []
    outbox = []; reports = []; reportsLoaded = false; openIds = [:]; olderBuf = [:]; agentSupported = false; olderSupported = false; closeSupported = false; stopSupported = false; newSessionSupported = false; newSessionIssue = [:]; membersSupported = false; members = [:]; wanted = [:]; watched = [:]; pendingAcks = [:]
    keepTask?.cancel(); keepTask = nil
  }

  /// Layout diagnostic line: os_log plus the Settings diagnostics list.
  func diag(_ line: String) { append("layout: " + line) }

  private func append(_ line: String) {
    logger.notice("\(line, privacy: .public)")
    lines.append(line)
    if lines.count > 500 { lines.removeFirst(lines.count - 500) }
  }

  // MARK: demo data (launch with `-uiDemo office|hq|reports|settings|onboarding|pairing|error`; no network, for screenshots)

  private func loadDemo(_ scene: String) {
    let now = Int(Date().timeIntervalSince1970 * 1000)
    if scene == "onboarding" || scene == "pairing" || scene == "error" {
      state = scene == "pairing" ? "pairing" : "unpaired"
      if scene == "error" { pairError = "expired" }
      return
    }
    closeSupported = true; stopSupported = true; newSessionSupported = true; membersSupported = true
    if scene == "team" {
      teamSupported = true
      team = TeamMember.decode([
        ["id": "s-a1b2c3", "name": "Ada", "role": "UX Designer", "avatar": ["kind": "mascot", "shape": "round", "color": "blue"], "lastPreview": ["text": "The new onboarding flow is ready for review.", "mine": false], "at": now - 120_000, "running": true],
        ["id": "s-d4e5f6", "name": "Linus", "role": "Backend Engineer", "avatar": ["kind": "mascot", "shape": "round", "color": "green"], "lastPreview": ["text": "Ship it after the migration.", "mine": true], "at": now - 3_600_000, "running": false],
        ["id": "s-0a1b2c", "name": "Grace", "role": "", "avatar": NSNull(), "at": 0, "running": false],
      ])
    }
    members["p1"] = MemberRow.decode([
      ["id": "m1", "name": "Ada", "role": "UX Designer", "busy": true],
      ["id": "m2", "name": "Linus", "role": "Backend Engineer", "busy": false],
      ["id": "m3", "name": "Grace", "role": ""],
    ])
    paired = PairedDesktop(["pub": String(repeating: "a", count: 64), "secret": String(repeating: "b", count: 64), "name": "Studio MacBook Pro"])
    state = "online"
    projects = [
      Project(id: "p1", name: "agent-office", engine: "claude", status: "approval", working: 0, sessions: 2, attention: "permission", tool: "Bash npm test"),
      Project(id: "p2", name: "clawd-office", engine: "claude", status: "working", working: 2, sessions: 3, attention: nil, tool: "Edit link.js"),
      Project(id: "p3", name: "nodesyai-connect", engine: "agy", status: "idle", working: 0, sessions: 1, attention: "done", tool: nil, pin: 1),
      Project(id: "p4", name: "docs-site", engine: "opencode", status: "idle", working: 0, sessions: 0, attention: nil, tool: nil),
    ]
    hasView = true; hqStatus = "working"; delivered = 12
    var hq = Stream()
    hq.items = [
      HQItem(id: "1", kind: "user", at: now - 600_000, text: "What is blocking the release?", toolId: nil),
      HQItem(id: "2", kind: "tool", at: now - 590_000, text: "Read ios/README.md", toolId: "t1"),
      HQItem(id: "3", kind: "assistant", at: now - 580_000, text: "The only open item is the iOS build 4 upload. The archive is ready and agent-office has one pending approval for `npm test`.", toolId: nil),
      HQItem(id: "4", kind: "user", at: now - 120_000, text: "Ask agent-office to run the tests and report back", toolId: nil),
      HQItem(id: "5", kind: "assistant", at: now - 100_000, text: "Dispatched. I will post a report when the run finishes.", toolId: nil),
    ]
    hq.toolResults = ["t1": false]
    streams["hq"] = hq
    var live = Stream()
    live.items = [
      HQItem(id: "a1", kind: "user", at: now - 900_000, text: "Run the link tests and fix whatever fails", toolId: nil),
      HQItem(id: "a2", kind: "assistant", at: now - 880_000, text: "I'll start with the full link suite, then look at any failures.", toolId: nil),
      HQItem(id: "a3", kind: "tool", at: now - 870_000, text: "Read app/src/link-wire.js", toolId: "u1"),
      HQItem(id: "a4", kind: "tool", at: now - 860_000, text: "Grep validateCtl", toolId: "u2"),
      HQItem(id: "a5", kind: "tool", at: now - 850_000, text: "Edit app/src/link.js", toolId: "u3"),
      HQItem(id: "a6", kind: "assistant", at: now - 800_000, text: "The ctl2 validators are in. Now I'll run the suite to confirm nothing regressed.", toolId: nil),
      HQItem(id: "a7", kind: "tool", at: now - 30_000, text: "Bash npm test", toolId: "u4"),
    ]
    live.toolResults = ["u1": false, "u2": false, "u3": false]
#if DEBUG
    // Layout repro fixture: launch with `-uiLong YES -uiSession YES` to fill the session with long unbreakable tokens.
    if UserDefaults.standard.bool(forKey: "uiLong") {
      let url = "https://example.com/very/long/path/segment/that/never/breaks/and/keeps/going/on/and/on/and/on/file_name_with_underscores_and_digits_1234567890.json?token=abcdefghijklmnopqrstuvwxyz0123456789"
      live.items = [
        HQItem(id: "l1", kind: "user", at: now - 900_000, text: "Check " + url, toolId: nil),
        HQItem(id: "l2", kind: "assistant", at: now - 880_000, text: "The file lives at /Users/someone/Documents/Projects/agent-office/ios/AgentOfficeRemote/Sessions.swift_and_a_very_long_unbroken_identifier_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 and " + url, toolId: nil),
        HQItem(id: "l3", kind: "tool", at: now - 870_000, text: "Agent", toolId: "x1"),
        HQItem(id: "l4", kind: "tool", at: now - 860_000, text: "Bash " + url, toolId: "x2"),
        HQItem(id: "l5", kind: "assistant", at: now - 850_000, text: "Short reply.", toolId: nil),
        HQItem(id: "l6", kind: "tool", at: now - 840_000, text: "Read " + url, toolId: "x3"),
        HQItem(id: "l7", kind: "tool", at: now - 830_000, text: "Grep " + url, toolId: "x4"),
        HQItem(id: "l8", kind: "tool", at: now - 820_000, text: "Agent", toolId: "x5"),
        HQItem(id: "l9", kind: "assistant", at: now - 100_000, text: "Normal text paragraph that should wrap at the inset like every other message in this transcript, however long it gets.", toolId: nil),
      ]
      live.toolResults = ["x1": false, "x2": false]
      if UserDefaults.standard.bool(forKey: "uiStream") {   // streaming repro: grow the last assistant text and keep the typing dots up
        Task { @MainActor [weak self] in
          for n in 0..<400 {
            try? await Task.sleep(nanoseconds: 150_000_000)
            guard let self else { return }
            for key in ["p1", "p1/s1"] { self.streams[key]?.items[self.streams[key]!.items.count - 1].text += n % 7 == 0 ? " https://example.com/streaming/long/unbroken/path/segment/number/\(n)/abcdefghijklmnopqrstuvwxyz0123456789 " : "word\(n) " }
          }
        }
      }
    }
#endif
    streams["p1/s1"] = live
    streams["p1"] = live   // the main session opens without a sid
#if DEBUG
    // Busy-state repro: `-uiBusy YES -uiSession YES` shows the typing row (working, no approval) and appends tool chips and text.
    if UserDefaults.standard.bool(forKey: "uiBusy") {
      // Real assistant messages (Turkish, bold, bullet list) from the session where the shift was photographed.
      let replay: [String] = [
        "Düzeltme: ilk mesajımda build 26'nın Apple'a hiç gitmediğini söylemiştim, bu yanlıştı. Apple'da build 26 var ve işlenmesi bitmiş görünüyor (durum: geçerli). Dün saat 18:30 civarında yüklenmiş; Expo'daki denemelerden biri sonunda tamamlanmış.\n\nTelefonda görmemenin iki olası nedeni var:\n- **Sürüm numarası:** build 26'nın içinde sürüm 1.2 değil 1.0 yazıyor. Yani TestFlight'ta \"1.2\" altında değil, ayrı bir **1.0 (26)** satırında duruyor olabilir. Önce TestFlight'ta 1.0 başlığına bak.\n- **Şifreleme beyanı veya test grubu:** Beyan eksikse ya da build bir test grubuna eklenmemişse, Apple'da geçerli görünse bile test edenlere açılmaz. Bu ikisi henüz kontrol edilmedi.\n\nAynı ajanı geri gönderdim. Build'in hangi sürüm altında durduğuna, şifreleme beyanına ve test grubuna bakacak. Beyan eksikse dolduracak, build'i 25'in bulunduğu test grubuna ekleyecek. Sonucu gelince yazacağım.",
        "Nedeni bulundu. Build 26 yanlış sürüm numarasıyla derlenmiş: içinde 1.2 değil **1.0** yazıyor. Bu yüzden TestFlight'ta 1.2 altında değil, **1.0 (26)** başlığı altında duruyor. Telefonda 1.0 başlığına bakarsan oradan şimdi kurabilirsin; iç test grubunda açık ve şifreleme beyanı tamam.\n\nBunu kalıcı düzeltmek için doğru sürüm numarasıyla **1.2 (27)** derletip yüklüyorum.",
        "Ajan önce 26'nın neden 1.0 olarak derlendiğini bulacak. Sonra güncel koddan doğru sürüm numarasıyla 1.2 (27)'yi derleyip doğrudan Apple'a yükleyecek ve iç test grubuna ekleyecek. Build'i dış test grubuna eklemeyecek, çünkü bu Apple'ın beta incelemesini başlatır.\n\nBu derleme, yükleme ve Apple'ın işlemesi yaklaşık yarım saat sürer. O sırada denemek istersen telefonda 1.0 (26)'yı kurabilirsin. 1.2 (27) TestFlight'ta görününce haber vereceğim."
      ]
      Task { @MainActor [weak self] in
        for n in 0..<40 {
          try? await Task.sleep(nanoseconds: 1_500_000_000)
          guard let self else { return }
          if n == 0 {
            if let i = self.projects.firstIndex(where: { $0.id == "p1" }) { self.projects[i].status = "working" }
            self.asks["p1"] = []
          }
          for key in ["p1", "p1/s1"] {
            self.streams[key]?.items.append(HQItem(id: "b\(n)", kind: n % 2 == 0 ? "tool" : "assistant", at: Int(Date().timeIntervalSince1970 * 1000), text: n % 2 == 0 ? "Agent" : replay[(n / 2) % replay.count], toolId: n % 2 == 0 ? "bx\(n)" : nil))
          }
        }
      }
    }
#endif
    details["p1"] = ProjectDetail(sessions: [
      ProjectSession(id: "s1", title: "Run the link tests and fix whatever fails", at: now - 30_000, running: true, main: true),
      ProjectSession(id: "s2", title: "Add the project screen to the iOS app", at: now - 7_200_000, running: true, main: false),
      ProjectSession(id: "s3", title: "Why does the pairing QR expire early?", at: now - 86_400_000, running: false, main: false),
      ProjectSession(id: "s4", title: "Release notes for 0.22.54", at: now - 172_800_000, running: false, main: false),
      ProjectSession(id: "s5", title: "Draft the phone session list notes", at: now - 259_200_000, running: false, main: false, closed: true),
    ], loaded: true, failed: false, closedCount: 1)
    asks["p1"] = [Ask(id: "k1", project: "p1", kind: "permission", tool: "Bash", detail: "npm test -- --runInBand", options: [], at: now - 20_000)]
    details["p2"] = ProjectDetail(sessions: [ProjectSession(id: "t1", title: "Polish the viewer smoke test", at: now - 60_000, running: true, main: true)], loaded: true, failed: false)
    outbox = [OutMessage(id: "o1", text: "Pause nodesyai-connect for now", at: Date(), status: .queued, reason: nil)]
    reports = [
      Report(id: "r1", at: now - 3_600_000, project: "agent-office", title: "Link tests green", summary: "All 214 link tests pass on the testnet.\n\nThe controller protocol (ctl-view, ctl-hq, ctl-reports) was exercised end to end. No regressions in pairing."),
      Report(id: "r2", at: now - 86_400_000, project: "clawd-office", title: "Viewer smoke test", summary: "The viewer renders 4 projects and the approval badge."),
      Report(id: "r3", at: now - 172_800_000, project: "nodesyai-connect", title: "Deploy finished", summary: "Version 3.121 deployed. Health checks passed."),
    ]
    reportsLoaded = true
    board = [
      NeedsItem(id: "t7", title: "iOS Agent Office Remote: fix the dictation language menu", project: "clawd-office", reason: "lost", at: now - 7_200_000, task: "7"),
      NeedsItem(id: "t9", title: "Run the nightly CI check and report", project: "agent-office", reason: "failed", at: now - 18_000_000, task: "9"),
    ]
    lines = ["demo mode: no worklet is running"]
    if UserDefaults.standard.bool(forKey: "uiMacOutdated") { macOutdated = true }
  }
}

enum UIDeviceName {
  static var value: String { "iPhone" }
}

/// One spoken reply from the Mac for a project (ctl-voice).
struct VoiceReply: Equatable { let seq: Int; let project: String; let say: String; var turn: String? = nil }
