import SwiftUI
import PhotosUI
import CryptoKit
import UniformTypeIdentifiers

/// Files and photos a person attaches to a message. Each one is uploaded to the Mac in frames (ctl-attach-begin,
/// ctl-attach-chunk, ctl-attach-end); the message then names the finished uploads by id.
@MainActor
final class UploadCenter: ObservableObject {
  struct Item: Identifiable, Equatable {
    enum Phase: Equatable { case starting, uploading, done, failed(String) }
    let id: String
    var name: String
    var size: Int
    var sent: Int = 0
    var phase: Phase = .starting
    var fraction: Double { size == 0 ? 0 : min(1, Double(sent) / Double(size)) }
  }

  static let maxBytes = 10 * 1024 * 1024
  static let maxCount = 3
  static let chunkBytes = 32 * 1024
  /// Longest side of an attached photo and its JPEG quality.
  static let photoSide: CGFloat = 2048
  static let photoQuality: CGFloat = 0.8

  @Published private(set) var items: [Item] = []
  private var payloads: [String: Data] = [:]
  private var timeouts: [String: Task<Void, Never>] = [:]
  private let transport: ([String: Any]) -> Void

  init(transport: @escaping ([String: Any]) -> Void) { self.transport = transport }

  var busy: Bool { items.contains { $0.phase == .starting || $0.phase == .uploading } }
  var readyIds: [String] { items.filter { $0.phase == .done }.map(\.id) }
  var failure: String? { for i in items { if case .failed(let r) = i.phase { return r } }; return nil }

  /// File names go over the wire up to 255 characters; a longer one is cut in the middle of the stem, the extension stays.
  nonisolated static func shortName(_ name: String) -> String {
    guard name.count > 255 else { return name }
    let ext = (name as NSString).pathExtension
    let tail = ext.isEmpty ? "" : "." + String(ext.prefix(16))
    return String(name.prefix(255 - tail.count)) + tail
  }

  func add(name: String, data: Data, sha: String) {
    guard items.count < Self.maxCount else { fail(nil, "attach-limit"); return }
    guard !data.isEmpty, data.count <= Self.maxBytes else { fail(nil, "attach-too-large"); return }
    let id = UUID().uuidString.lowercased()
    let name = Self.shortName(name)
    items.append(Item(id: id, name: name, size: data.count))
    payloads[id] = data
    transport(["t": "ctl-attach-begin", "id": id, "name": name, "size": data.count, "sha256": sha])
    timeouts[id] = Task { [weak self] in   // no answer to the begin frame: the link dropped it
      try? await Task.sleep(nanoseconds: 8_000_000_000)
      guard !Task.isCancelled else { return }
      self?.fail(id, "offline")
    }
  }

  /// The person removed a chip: tell the Mac to forget the upload too, so it does not count toward the 3-file limit.
  func remove(_ id: String) {
    payloads[id] = nil; timeouts[id]?.cancel()
    if items.contains(where: { $0.id == id }) { transport(["t": "ctl-attach-cancel", "id": id]) }
    items.removeAll { $0.id == id }
  }
  /// The message that named the finished uploads was sent: the Mac owns them now, so no cancel frame.
  func consumed() {
    for i in items { payloads[i.id] = nil; timeouts[i.id]?.cancel() }
    items = []
  }
  func owns(_ id: String) -> Bool { items.contains { $0.id == id } }

  /// An answer from the Mac to one of our frames.
  func ack(_ id: String, status: String, reason: String?) {
    guard let i = items.firstIndex(where: { $0.id == id }) else { return }
    if status == "rejected" { fail(id, reason ?? "failed"); return }
    timeouts[id]?.cancel()
    if items[i].phase == .starting { items[i].phase = .uploading; Task { await self.stream(id) } }
    else if items[i].phase == .uploading { items[i].phase = .done; payloads[id] = nil }
  }

  private func stream(_ id: String) async {
    guard let data = payloads[id] else { return }
    var seq = 0, offset = 0
    while offset < data.count {
      guard let i = items.firstIndex(where: { $0.id == id }), items[i].phase == .uploading else { return }
      let end = min(offset + Self.chunkBytes, data.count)
      transport(["t": "ctl-attach-chunk", "id": id, "seq": seq, "data": data.subdata(in: offset..<end).base64EncodedString()])
      items[i].sent = end
      offset = end; seq += 1
      try? await Task.sleep(nanoseconds: 15_000_000)   // let the link drain and the progress bar draw
    }
    guard items.contains(where: { $0.id == id && $0.phase == .uploading }) else { return }
    transport(["t": "ctl-attach-end", "id": id])
    timeouts[id] = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 20_000_000_000)
      guard !Task.isCancelled else { return }
      self?.fail(id, "offline")
    }
  }

  private func fail(_ id: String?, _ reason: String) {
    guard let id else { error = reason; return }
    timeouts[id]?.cancel(); payloads[id] = nil
    if let i = items.firstIndex(where: { $0.id == id }) { items[i].phase = .failed(reason) }
  }
  @Published var error: String?

  static func reasonText(_ r: String) -> String {
    switch r {
    case "outdated": return String(localized: "Update Agent Office on your computer to attach files")
    case "attach-too-large", "too-large": return String(localized: "That file is too large (10 MB max)")
    case "attach-limit", "open-cap": return String(localized: "You can attach 3 files per message")
    case "attach-unreadable": return String(localized: "Couldn't read that file")
    case "offline": return String(localized: "Upload failed, check your connection")
    case "rate-limited": return String(localized: "Too many uploads, slow down")
    default: return String(localized: "Couldn't upload that file")
    }
  }

  /// Reads a file the person picked (a security-scoped URL outside the app's sandbox).
  func addFile(_ url: URL) {
    Task {
      // reading and hashing a big file must not block the main thread
      let loaded: (Data, String)? = await Task.detached(priority: .userInitiated) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe), data.count <= UploadCenter.maxBytes else { return nil }
        return (data, Self.sha256(data))
      }.value
      guard let (data, sha) = loaded else { error = "attach-unreadable"; return }
      error = nil
      add(name: url.lastPathComponent, data: data, sha: sha)
    }
  }

  nonisolated static func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

  /// Reads a photo and shrinks it (long edge 2048, JPEG 0.8) before it is uploaded.
  func addPhoto(_ item: PhotosPickerItem) async {
    guard let raw = try? await item.loadTransferable(type: Data.self) else { error = "attach-unreadable"; return }
    let side = Self.photoSide, quality = Self.photoQuality
    let made: (Data, String)? = await Task.detached(priority: .userInitiated) {
      guard let image = UIImage(data: raw) else { return nil }
      let scale = min(1, side / max(image.size.width, image.size.height))
      let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
      let format = UIGraphicsImageRendererFormat(); format.scale = 1
      let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
      guard let jpeg = small.jpegData(compressionQuality: quality) else { return nil }
      return (jpeg, Self.sha256(jpeg))
    }.value
    guard let (jpeg, sha) = made else { error = "attach-unreadable"; return }
    error = nil
    add(name: "photo-\(items.count + 1).jpg", data: jpeg, sha: sha)
  }
}

/// The chips with upload progress above the composer, and the error line.
struct AttachStrip: View {
  @ObservedObject var uploads: UploadCenter

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if !uploads.items.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: Space.s) {
            ForEach(uploads.items) { a in
              HStack(spacing: 6) {
                switch a.phase {
                case .done: Image(systemName: "paperclip")
                case .failed: Image(systemName: "exclamationmark.circle").foregroundColor(Theme.danger)
                default: ProgressView(value: a.fraction).progressViewStyle(.circular).scaleEffect(0.6).frame(width: 14, height: 14)
                }
                Text(a.name).lineLimit(1)
                if case .uploading = a.phase { Text("\(Int(a.fraction * 100))%").monospacedDigit() }
                Button { uploads.remove(a.id) } label: { Image(systemName: "xmark.circle.fill") }
              }
              .font(.caption).foregroundColor(Theme.muted)
              .padding(.horizontal, Space.s).padding(.vertical, 4)
              .background(Theme.card, in: Capsule())
            }
          }
        }
      }
      if let r = uploads.failure ?? uploads.error { Text(UploadCenter.reasonText(r)).font(.caption).foregroundColor(Theme.danger) }
    }
  }
}
