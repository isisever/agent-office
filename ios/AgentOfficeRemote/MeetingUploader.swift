import Foundation
import CryptoKit

/// Uploads one local meeting to the paired Mac: begin (resume at `have`) -> data frames -> end per chunk, then done.
/// A chunk the Mac already confirmed is skipped; the chunk still being written is never touched.
final class MeetingUploader {
  let request: ([String: Any]) async -> [String: Any]?
  let sendData: ([String: Any]) -> Void
  init(request: @escaping ([String: Any]) async -> [String: Any]?, sendData: @escaping ([String: Any]) -> Void) {
    self.request = request; self.sendData = sendData
  }

  private func rid() -> String { "u" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<1_000_000), radix: 36) }

  static func sha256Hex(_ url: URL) -> String? {
    guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? h.close() }
    var hasher = SHA256()
    while let d = try? h.read(upToCount: 256 * 1024), !d.isEmpty { hasher.update(data: d) }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  /// Returns true once the Mac confirmed the whole meeting (`meet-up-done`); the caller then deletes the files.
  func upload(_ m: inout LocalMeeting, progress: @escaping (Double) -> Void) async -> Bool {
    MeetingStore.compact(&m)
    let chunks = MeetingStore.chunks(m.mid).filter { $0.index != m.openChunk }
    // The Mac forgot a chunk we think it has (its meeting is gone): start over.
    if let first = chunks.first(where: { m.chunksDone.contains($0.index) }), let sha = Self.sha256Hex(first.url),
       let ack = await request(["t": "meet-up-begin", "id": rid(), "mid": m.mid, "title": m.title, "createdAt": m.createdAt,
                                "chunk": first.index, "size": first.size, "sha256": sha, "ext": "m4a"]),
       ack["ok"] as? Bool == true, MeetingLogic.macForgotChunk(have: ack["have"] as? Int, size: first.size) {
      m.chunksDone = []; MeetingStore.save(m)
    }
    let total = max(1, chunks.reduce(0) { $0 + $1.size })
    var sent = chunks.filter { m.chunksDone.contains($0.index) }.reduce(0) { $0 + $1.size }
    for c in chunks where !m.chunksDone.contains(c.index) {
      guard c.size > 0, let sha = Self.sha256Hex(c.url) else { if m.finished { return false }; continue }   // never skip into a gap of a finished meeting
      var confirmed = false
      for _ in 0..<2 where !confirmed {   // one retry after a checksum failure
        let begin: [String: Any] = ["t": "meet-up-begin", "id": rid(), "mid": m.mid, "title": m.title, "createdAt": m.createdAt,
                                    "chunk": c.index, "size": c.size, "sha256": sha, "ext": "m4a"]
        guard let ack = await request(begin), ack["ok"] as? Bool == true else { return false }
        let from = MeetingLogic.resumeOffset(have: ack["have"] as? Int, size: c.size)
        guard let h = try? FileHandle(forReadingFrom: c.url) else { return false }
        defer { try? h.close() }
        var n = 0
        for f in MeetingLogic.dataFrames(size: c.size, from: from) {
          try? h.seek(toOffset: UInt64(f.off))
          guard let d = try? h.read(upToCount: f.len), !d.isEmpty else { return false }
          sendData(["t": "meet-up-data", "mid": m.mid, "chunk": c.index, "off": f.off, "data": d.base64EncodedString()])
          progress(MeetingLogic.progress(sentBytes: sent + f.off + f.len, totalBytes: total))
          n += 1
          if n % 8 == 0 { try? await Task.sleep(nanoseconds: 40_000_000) }   // keep the IPC writes ordered and the link unflooded
        }
        guard let end = await request(["t": "meet-up-end", "id": rid(), "mid": m.mid, "chunk": c.index]) else { return false }
        if end["ok"] as? Bool == true { confirmed = true } else if end["reason"] as? String != "checksum" { return false }
      }
      guard confirmed else { return false }
      sent += c.size
      m.chunksDone.append(c.index)
      MeetingStore.save(m)
    }
    guard m.finished else { return false }   // still recording: only the finished chunks went up
    let done: [String: Any] = ["t": "meet-up-done", "id": rid(), "mid": m.mid, "chunks": MeetingLogic.contiguousCount(chunks.map { $0.index }), "durationMs": m.durationMs]
    guard let ack = await request(done), ack["ok"] as? Bool == true else { return false }
    progress(1)
    return true
  }
}
