import Foundation

/// Safety net for the voice conversation: the Mac normally sends the spoken reply as ctl-voice, but when that event never
/// arrives (a turn without a `say`, a merged or unprompted turn) the assistant text still shows up in the transcript.
/// Once a new assistant message is there and the project is no longer working, the phone speaks it instead of hanging on "Thinking".
enum VoiceFallback {
  struct Entry { let id: String; let kind: String; let text: String }
  static let maxChars = 1000
  /// How long the transcript reply must stand alone (no ctl-voice, project idle) before the phone speaks it.
  static let graceSeconds = 3.0

  /// Ids of the assistant messages that already existed when the utterance was sent.
  static func assistantIds(_ items: [Entry]) -> Set<String> {
    Set(items.filter { $0.kind == "assistant" }.map { $0.id })
  }

  /// The text to speak: the newest assistant message that was not there at send time, only when the project is not working.
  /// nil while the turn may still produce more, or when nothing new has arrived.
  static func text(items: [Entry], known: Set<String>, projectStatus: String?) -> String? {
    guard projectStatus == "idle" else { return nil }   // working: more may come; approval or unknown: not a finished reply
    guard let last = items.last(where: { $0.kind == "assistant" && !known.contains($0.id) }) else { return nil }
    let t = last.text.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : String(t.prefix(maxChars))
  }
}

extension VoiceFallback {
  /// Whether a ctl-voice belongs to the current utterance: an old Mac echoes no turn id (accept), otherwise the ids must match.
  static func accepts(replyTurn: String?, current: String?) -> Bool {
    guard let replyTurn else { return true }
    return replyTurn == current
  }
}
