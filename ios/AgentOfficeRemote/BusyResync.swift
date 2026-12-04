import Foundation

/// Pure rules for clearing a send/answer/stop "busy" flag that no ack will ever clear (the app was suspended, the link dropped).
enum BusyResync {
  static let ackTimeout: TimeInterval = 8

  /// Ids of pending requests older than the ack timeout.
  /// After a resume the held acks are still arriving: nothing expires until `grace` seconds after `resumedAt`.
  static let resumeGrace: TimeInterval = 2

  static func expired(_ pending: [(id: String, at: Date)], now: Date, timeout: TimeInterval = ackTimeout, resumedAt: Date? = nil, grace: TimeInterval = resumeGrace) -> [String] {
    if let r = resumedAt, now.timeIntervalSince(r) < grace { return [] }
    return pending.filter { now.timeIntervalSince($0.at) >= timeout }.map { $0.id }
  }

  /// Busy keys that no pending request owns any more: nothing can ever clear them.
  static func orphanKeys(busy: Set<String>, live: Set<String>) -> Set<String> { busy.subtracting(live) }
}
