import Foundation

/// Result of folding one recognizer result into the running dictation transcript.
struct TranscriptState: Equatable {
  /// Text that is final and never rewritten again (typed draft plus earlier segments).
  var committed: String
  /// The current in-progress segment; empty right after a commit.
  var partial: String
  /// What the composer should show: committed + " " + partial.
  var display: String { TranscriptMerge.join(committed, partial) }
}

enum TranscriptMerge {
  static func join(_ a: String, _ b: String) -> String {
    let x = a.trimmingCharacters(in: .whitespacesAndNewlines)
    let y = b.trimmingCharacters(in: .whitespacesAndNewlines)
    return x.isEmpty ? y : (y.isEmpty ? x : x + " " + y)
  }

  /// True when `new` looks like a revision or extension of `previous` (same segment),
  /// false when the recognizer started a fresh segment (for example after a pause on iOS 17+).
  static func isContinuation(previous: String, new: String) -> Bool {
    let p = Array(previous.lowercased()), n = Array(new.lowercased())
    if p.isEmpty || n.isEmpty { return true }
    var common = 0
    while common < p.count, common < n.count, p[common] == n[common] { common += 1 }
    // Revisions keep most of the earlier text; a new segment shares (almost) nothing with its start.
    return common >= max(1, min(p.count, n.count) / 2)
  }

  /// Folds a new recognizer result into the transcript.
  /// - A new partial that does not continue the previous one commits the previous partial first.
  /// - An empty new partial never erases text that was already heard.
  /// - A final result commits the segment, so the next result starts a clean segment.
  static func mergeTranscript(committed: String, previousPartial: String, newPartial: String, isFinal: Bool) -> TranscriptState {
    var committed = committed
    var current = newPartial.trimmingCharacters(in: .whitespacesAndNewlines)
    let prev = previousPartial.trimmingCharacters(in: .whitespacesAndNewlines)
    if current.isEmpty {
      current = prev
    } else if !prev.isEmpty && !isContinuation(previous: prev, new: current) {
      committed = join(committed, prev)
    }
    if isFinal { return TranscriptState(committed: join(committed, current), partial: "") }
    return TranscriptState(committed: committed, partial: current)
  }
}
