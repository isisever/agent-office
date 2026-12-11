import Foundation
import Combine

// Pure logic (chunk naming, resume offsets, paging) is Foundation-only and covered by ios/tests/main.swift.

enum MeetingLogic {
  static let chunkSeconds = 300
  static let frameBytes = 32 * 1024   // raw bytes per meet-up-data frame (base64 stays under the 64 KB frame cap)

  /// Chunks are numbered from 1: chunk-0001.m4a (the wire allows at most 999).
  static func chunkName(_ index: Int) -> String { String(format: "chunk-%04d.m4a", index) }
  static func chunkIndex(fromName name: String) -> Int? {
    guard name.hasPrefix("chunk-"), name.hasSuffix(".m4a") else { return nil }
    let digits = name.dropFirst(6).dropLast(4)
    guard digits.count == 4, let n = Int(digits), n >= 1, n <= 999 else { return nil }
    return n
  }
  /// The phone creates meeting ids as `p-<uuid>` (the desktop enforces ^p-[0-9a-f-]{36}$).
  static func newMid() -> String { "p-" + UUID().uuidString.lowercased() }
  static func isPhoneMid(_ s: String) -> Bool {
    guard s.count == 38, s.hasPrefix("p-") else { return false }
    return s.dropFirst(2).allSatisfy { "0123456789abcdef-".contains($0) }
  }
  /// Where to resume a chunk upload: the desktop's `have`, clamped; a `have` beyond the file means start over.
  static func resumeOffset(have: Int?, size: Int) -> Int {
    guard let h = have, h >= 0, h <= size else { return 0 }
    return h
  }
  /// The data frames still to send for a chunk of `size` bytes starting at `from`.
  static func dataFrames(size: Int, from: Int, frameBytes: Int = MeetingLogic.frameBytes) -> [(off: Int, len: Int)] {
    var out: [(off: Int, len: Int)] = []
    var off = max(0, from)
    while off < size { let n = min(frameBytes, size - off); out.append((off, n)); off += n }
    return out
  }
  /// Highest N such that chunks 1...N are all present: the Mac's `meet-up-done` check needs chunk-0001..N with no gaps.
  static func contiguousCount(_ indexes: [Int]) -> Int {
    let set = Set(indexes); var n = 0
    while set.contains(n + 1) { n += 1 }
    return n
  }
  /// `meet-up-begin` answered have 0 for a chunk we think the Mac confirmed: the Mac forgot the meeting, so re-send everything.
  static func macForgotChunk(have: Int?, size: Int) -> Bool { size > 0 && (have ?? 0) == 0 }
  static func progress(sentBytes: Int, totalBytes: Int) -> Double {
    totalBytes <= 0 ? 0 : min(1, max(0, Double(sentBytes) / Double(totalBytes)))
  }
  static func timer(_ seconds: Double) -> String {
    let s = Int(max(0, seconds)); return String(format: "%02d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60)
  }
}

/// Accumulates the pages of a paged part (transcript segments or analysis items). Pages arrive in cursor order;
/// a repeated cursor (a retried request) is ignored so nothing is duplicated.
struct PagedParts {
  private(set) var items: [Any] = []
  private(set) var next: Int? = 0     // the cursor to ask for; nil once the last page arrived
  private(set) var seen = Set<Int>()
  var isComplete: Bool { next == nil }
  /// Returns false when the page was a duplicate or out of order.
  @discardableResult
  mutating func add(cursor: Int, data: [Any], next n: Int?, last: Bool) -> Bool {
    guard !seen.contains(cursor), cursor == (next ?? -1) else { return false }
    seen.insert(cursor)
    items.append(contentsOf: data)
    next = last ? nil : n
    if !last && n == nil { next = nil }   // a page without a next cursor ends the walk instead of looping
    return true
  }
}

/// A recording kept on the phone until the Mac confirmed the whole meeting.
struct LocalMeeting: Codable, Identifiable, Equatable {
  var mid: String
  var title: String
  var createdAt: Int          // ms since epoch
  var durationMs: Int = 0
  var finished = false        // Stop was pressed (or the app relaunched after a crash)
  var openChunk: Int? = nil   // the chunk being written right now: never uploaded
  var chunksDone: [Int] = []  // chunks the Mac confirmed
  var id: String { mid }
}

enum MeetingStore {
  static var root: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("meetings", isDirectory: true)
  }
  static func dir(_ mid: String) -> URL { root.appendingPathComponent(mid, isDirectory: true) }
  static func metaURL(_ mid: String) -> URL { dir(mid).appendingPathComponent("meta.json") }
  static func save(_ m: LocalMeeting) {
    guard MeetingLogic.isPhoneMid(m.mid) else { return }
    try? FileManager.default.createDirectory(at: dir(m.mid), withIntermediateDirectories: true,
                                             attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    if let data = try? JSONEncoder().encode(m) {
      try? data.write(to: metaURL(m.mid), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
  }
  static func load() -> [LocalMeeting] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
    return names.filter(MeetingLogic.isPhoneMid).compactMap { n in
      guard let d = try? Data(contentsOf: metaURL(n)) else { return nil }
      return try? JSONDecoder().decode(LocalMeeting.self, from: d)
    }.sorted { $0.createdAt > $1.createdAt }
  }
  static func chunks(_ mid: String) -> [(index: Int, url: URL, size: Int)] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: dir(mid).path)) ?? []
    return names.compactMap { n -> (Int, URL, Int)? in
      guard let i = MeetingLogic.chunkIndex(fromName: n) else { return nil }
      let u = dir(mid).appendingPathComponent(n)
      let size = (try? FileManager.default.attributesOfItem(atPath: u.path)[.size] as? Int) ?? 0
      return (i, u, size)
    }.sorted { $0.0 < $1.0 }
  }

  /// The meeting being recorded right now in this process (set by the recorder); crash recovery never touches it.
  static var liveMid: String?
  private static var recovered = false

  /// Drops empty chunks of a finished meeting and renumbers the rest so chunk-0001..N has no gaps.
  /// Chunks the Mac already confirmed keep their number; if a confirmed chunk sits behind a gap nothing is renumbered
  /// (the uploader then only reports the contiguous prefix).
  static func compact(_ m: inout LocalMeeting) {
    guard m.finished else { return }
    let fm = FileManager.default
    for c in chunks(m.mid) where c.index != m.openChunk && (c.size == 0 || !readable(c.url)) { try? fm.removeItem(at: c.url) }
    let left = chunks(m.mid).map { $0.index }
    guard let gap = (0..<left.count).first(where: { left[$0] != $0 + 1 }) else { return }
    if m.chunksDone.contains(where: { $0 > gap + 1 }) { return }
    for (i, old) in left.enumerated() where old != i + 1 {
      try? fm.moveItem(at: dir(m.mid).appendingPathComponent(MeetingLogic.chunkName(old)), to: dir(m.mid).appendingPathComponent(MeetingLogic.chunkName(i + 1)))
    }
    m.chunksDone = m.chunksDone.filter { $0 <= gap }
    save(m)
  }
  private static func readable(_ url: URL) -> Bool {
    guard let h = try? FileHandle(forReadingFrom: url) else { return false }
    defer { try? h.close() }
    return ((try? h.read(upToCount: 1)) ?? nil)?.isEmpty == false
  }

  /// Once per launch: a meeting with an open chunk and no live recorder crashed mid-recording. Keep the open chunk when
  /// `probe` says it is a readable audio file (returns its seconds), drop it otherwise, then mark the meeting finished.
  static func recoverCrashed(probe: (URL) -> Double?) {
    guard !recovered else { return }
    recovered = true
    for var m in load() where m.openChunk != nil && m.mid != liveMid {
      if let k = m.openChunk {
        let u = dir(m.mid).appendingPathComponent(MeetingLogic.chunkName(k))
        if !((try? FileManager.default.attributesOfItem(atPath: u.path)[.size] as? Int) ?? 0 > 0) || (probe(u) ?? 0) <= 0 { try? FileManager.default.removeItem(at: u) }
      }
      m.openChunk = nil; m.finished = true
      let secs = chunks(m.mid).reduce(0.0) { $0 + (probe($1.url) ?? 0) }
      m.durationMs = max(m.durationMs, Int(secs * 1000))
      if chunks(m.mid).isEmpty { remove(m.mid) } else { compact(&m); save(m) }
    }
  }
  static func remove(_ mid: String) { if MeetingLogic.isPhoneMid(mid) { try? FileManager.default.removeItem(at: dir(mid)) } }
}

/// What the model needs from the link (WorkletModel conforms in MeetingsView.swift).
protocol MeetingsTransport: AnyObject {
  var isOnline: Bool { get }
  func sendMeeting(_ message: [String: Any])
}

struct MeetingRow: Identifiable, Equatable {
  var id: String
  var title: String
  var createdAt: Int
  var durationMs: Int
  var state: String
  var progress: Double
  var source: String
}

@MainActor
final class MeetingsModel: ObservableObject {
  @Published var items: [MeetingRow] = []
  @Published var pending: [LocalMeeting] = []
  @Published var pendingProgress: [String: Double] = [:]
  @Published var uploadNote = ""      // e.g. "Waiting for your Mac"
  @Published var summary = ""
  @Published var decisions: [String] = []
  @Published var actions: [String] = []
  @Published var segments: [(start: Double, text: String)] = []
  @Published var transcriptDone = false
  @Published var detailLoading = false

  weak var transport: MeetingsTransport?
  private var waits: [String: CheckedContinuation<[String: Any]?, Never>] = [:]
  private var uploading = false
  private var transcript = PagedParts()
  private var currentMid = ""
  private var counter = 0

  /// Set by the app to read an m4a's duration; the default treats any non-empty file as one second of audio.
  static var probeSeconds: (URL) -> Double? = { _ in 1 }
  static var mock: Bool { UserDefaults.standard.bool(forKey: "uiMeetingsMock") }

  func nextId() -> String { counter += 1; return "mt\(Int(Date().timeIntervalSince1970 * 1000))x\(counter)" }

  func reloadPending() {
    MeetingStore.recoverCrashed(probe: MeetingsModel.probeSeconds)
    pending = MeetingStore.load().filter { $0.finished || !$0.chunksDone.isEmpty || $0.openChunk != nil }
    if Self.mock && pending.isEmpty {
      pending = [LocalMeeting(mid: "p-00000000-0000-0000-0000-000000000001", title: "Weekly sync (phone)",
                              createdAt: Int(Date().timeIntervalSince1970 * 1000) - 600_000, durationMs: 1_820_000, finished: true, chunksDone: [1, 2])]
      pendingProgress = ["p-00000000-0000-0000-0000-000000000001": 0.62]
      uploadNote = "Waiting for your Mac"
      items = [
        MeetingRow(id: "m-20261210-101500-ab12", title: "Customer call", createdAt: Int(Date().timeIntervalSince1970 * 1000) - 86_400_000, durationMs: 2_400_000, state: "done", progress: 1, source: "mac"),
        MeetingRow(id: "m-20261209-090000-cd34", title: "Planning", createdAt: Int(Date().timeIntervalSince1970 * 1000) - 172_800_000, durationMs: 3_100_000, state: "transcribing", progress: 0.4, source: "phone"),
      ]
    }
  }

  // MARK: requests

  /// Sends a request and waits for the frame carrying the same id (nil: offline or timed out).
  func request(_ msg: [String: Any], timeout: Double = 20) async -> [String: Any]? {
    guard let t = transport, t.isOnline, let id = msg["id"] as? String else { return nil }
    return await withCheckedContinuation { cont in
      waits[id] = cont
      t.sendMeeting(msg)
      Task { [weak self] in
        try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
        self?.finishWait(id, nil)
      }
    }
  }
  private func finishWait(_ id: String, _ frame: [String: Any]?) { if let c = waits.removeValue(forKey: id) { c.resume(returning: frame) } }

  /// Inbound meet-* frames from the worklet.
  func handle(_ f: [String: Any]) {
    if let id = f["id"] as? String, waits[id] != nil { finishWait(id, f); return }
    if f["t"] as? String == "meet-changed", let row = f["row"] as? [String: Any], let r = Self.row(row) {
      if let i = items.firstIndex(where: { $0.id == r.id }) { items[i] = r } else { items.insert(r, at: 0) }
    }
  }

  static func row(_ r: [String: Any]) -> MeetingRow? {
    guard let id = r["id"] as? String else { return nil }
    return MeetingRow(id: id, title: r["title"] as? String ?? id, createdAt: r["createdAt"] as? Int ?? 0, durationMs: r["durationMs"] as? Int ?? 0,
                      state: r["state"] as? String ?? "", progress: r["progress"] as? Double ?? 0, source: r["source"] as? String ?? "")
  }

  func refresh() async {
    reloadPending()
    guard !Self.mock else { return }
    guard let f = await request(["t": "meet-list", "id": nextId()]), let list = f["items"] as? [[String: Any]] else { return }
    items = list.compactMap(Self.row).sorted { $0.createdAt > $1.createdAt }
  }

  /// Opens a meeting: the analysis part first, then the transcript page by page.
  func open(_ mid: String) async {
    currentMid = mid; detailLoading = true
    summary = ""; decisions = []; actions = []; segments = []; transcriptDone = false; transcript = PagedParts()
    if Self.mock {
      summary = "The team agreed to ship the phone recorder this week."; decisions = ["Ship Meetings on the phone as a section of Reports"]
      actions = ["Review the upload resume flow"]; segments = [(0, "Welcome everyone."), (6, "Let us start with the recorder.")]
      transcriptDone = true; detailLoading = false; return
    }
    if let f = await request(["t": "meet-get", "id": nextId(), "mid": mid, "part": "analysis", "cursor": 0]), let d = f["data"] as? [String: Any] {
      summary = d["summary"] as? String ?? ""
      decisions = (d["decisions"] as? [Any])?.compactMap { ($0 as? String) ?? ($0 as? [String: Any])?["text"] as? String } ?? []
      actions = (d["actions"] as? [Any] ?? d["actionItems"] as? [Any])?.compactMap { ($0 as? String) ?? ($0 as? [String: Any])?["text"] as? String } ?? []
    }
    await loadMoreTranscript()
    detailLoading = false
  }

  func loadMoreTranscript() async {
    guard !transcriptDone, let cursor = transcript.next else { transcriptDone = true; return }
    guard let f = await request(["t": "meet-get", "id": nextId(), "mid": currentMid, "part": "transcript", "cursor": cursor]) else { return }
    let data = f["data"] as? [Any] ?? []
    let next = f["next"] as? Int
    let last = f["last"] as? Bool ?? (next == nil)
    if transcript.add(cursor: cursor, data: data, next: next, last: last) {
      segments.append(contentsOf: data.compactMap { s in
        guard let d = s as? [String: Any], let text = d["text"] as? String else { return nil }
        return (start: (d["start"] as? Double) ?? Double(d["start"] as? Int ?? 0), text: text)
      })
    }
    transcriptDone = transcript.isComplete
  }

  // MARK: uploads

  /// Uploads every finished chunk (and the meeting's `done`); safe to call repeatedly (foreground, reconnect, chunk finished).
  func pump() async {
    guard !uploading, !Self.mock else { return }
    uploading = true; defer { uploading = false }
    reloadPending()
    for var m in pending {
      guard transport?.isOnline == true else { uploadNote = "Waiting for your Mac"; return }
      uploadNote = ""
      let up = MeetingUploader(request: { [weak self] msg in await self?.request(msg, timeout: 30) },
                               sendData: { [weak self] msg in self?.transport?.sendMeeting(msg) })
      let ok = await up.upload(&m, progress: { [weak self] p in self?.pendingProgress[m.mid] = p })
      if ok { MeetingStore.remove(m.mid) } else if transport?.isOnline != true { uploadNote = "Waiting for your Mac" }
      reloadPending()
    }
  }
}
