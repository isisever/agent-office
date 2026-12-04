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
    let t = speakable(last.text)
    return t.isEmpty ? nil : String(t.prefix(maxChars))
  }

  /// How long the project must stay idle with no new assistant message before the phone gives up waiting and listens again.
  static let idleNoReplySeconds = 15.0

  /// True when the Mac reports the turn finished (idle) but nothing new was said: the voice UI must not stay on "Thinking".
  /// The idle counter may only run once the turn is under way: the project was seen non-idle since the send, or the send's ack
  /// has arrived. The "idle" that was true before the send must never trigger it.
  static func idleGateOpen(seenNonIdle: Bool, ackArrived: Bool) -> Bool { seenNonIdle || ackArrived }

  static func idleWithoutReply(items: [Entry], known: Set<String>, projectStatus: String?, gateOpen: Bool = true) -> Bool {
    gateOpen && projectStatus == "idle" && !items.contains { $0.kind == "assistant" && !known.contains($0.id) }
  }

  enum ScheduledListen { case listen, skip, deferToRecovery }
  /// What a delayed listen does when it fires: a newer phase cancels it; an interruption that began in the gap hands the listen to recovery.
  static func scheduledListen(generationMatches: Bool, off: Bool, interrupted: Bool) -> ScheduledListen {
    guard generationMatches, !off else { return .skip }
    return interrupted ? .deferToRecovery : .listen
  }

  /// An interruption that begins while a turn is thinking marks it "interrupted while waiting" (so recovery just keeps waiting) only
  /// the first time: a second interruption while already paused, or with a listen pending, must not flip that flag back.
  static func marksWaitingInterruption(waiting: Bool, interrupted: Bool, pendingListen: Bool) -> Bool {
    waiting && !interrupted && !pendingListen
  }

  /// Raw tags can still reach the phone (a non-voice turn or an older Mac sends the reply untouched): speak only the first
  /// closed `<say>` block when there is one, otherwise the text with any say tags removed.
  static func speakable(_ raw: String) -> String {
    let ws = CharacterSet.whitespacesAndNewlines
    if let open = raw.range(of: "<say>", options: .caseInsensitive),
       let close = raw.range(of: "</say>", options: .caseInsensitive, range: open.upperBound..<raw.endIndex) {
      let inner = raw[open.upperBound..<close.lowerBound].trimmingCharacters(in: ws)
      if !inner.isEmpty { return inner }
    }
    let stripped = raw.replacingOccurrences(of: "</?say>", with: "", options: [.regularExpression, .caseInsensitive])
    return stripped.trimmingCharacters(in: ws)
  }
}

extension VoiceFallback {
  /// Whether a ctl-voice belongs to the current utterance: an old Mac echoes no turn id (accept), otherwise the ids must match.
  static func accepts(replyTurn: String?, current: String?) -> Bool {
    guard let replyTurn else { return true }
    return replyTurn == current
  }
}
