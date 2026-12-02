import Foundation

/// The avatar of a team member (cap 'team'): a generated mascot, or a photo fetched by the sha of its bytes.
enum TeamAvatar: Equatable {
  case mascot(shape: String, color: String)
  case photo(hash: String)

  static func isHash(_ s: String) -> Bool {
    s.count == 64 && s.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
  }

  static func decode(_ raw: Any?) -> TeamAvatar? {
    guard let d = raw as? [String: Any], let kind = d["kind"] as? String else { return nil }
    if kind == "photo", let h = d["hash"] as? String, isHash(h) { return .photo(hash: h) }
    if kind == "mascot" { return .mascot(shape: d["shape"] as? String ?? "", color: d["color"] as? String ?? "") }
    return nil
  }
}

/// One member of the Team tab (`ctl-team` answer rows).
struct TeamMember: Identifiable, Equatable {
  let id: String          // staff id, e.g. "s-1a2b3c"
  let name: String
  let role: String        // "" when none
  let avatar: TeamAvatar?
  let preview: String     // last message text, "" when none
  let previewMine: Bool   // the last message was sent by the user
  let at: Int             // ms since epoch of the last activity, 0 when unknown
  let running: Bool

  /// The session id used for open/send of this member's chat.
  var sessionId: String { TeamIds.sessionId(id) }

  static func decode(_ raw: Any?) -> [TeamMember] {
    var seen = Set<String>()
    var out: [TeamMember] = []
    for case let row as [String: Any] in (raw as? [Any]) ?? [] {
      guard let id = row["id"] as? String, TeamIds.isStaffId(id), let name = row["name"] as? String, !name.isEmpty, seen.insert(id).inserted else { continue }
      let last = row["lastPreview"] as? [String: Any]
      out.append(TeamMember(id: id, name: name, role: row["role"] as? String ?? "", avatar: TeamAvatar.decode(row["avatar"]),
                            preview: last?["text"] as? String ?? "", previewMine: last?["mine"] as? Bool ?? false,
                            at: (row["at"] as? NSNumber)?.intValue ?? 0, running: row["running"] as? Bool ?? false))
    }
    return out
  }
}

enum TeamIds {
  static let prefix = "team:"

  /// Staff ids look like `s-` followed by 6 to 16 lowercase hex digits.
  static func isStaffId(_ s: String) -> Bool {
    guard s.hasPrefix("s-") else { return false }
    let hex = s.dropFirst(2)
    return (6...16).contains(hex.count) && hex.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
  }

  static func sessionId(_ staffId: String) -> String { prefix + staffId }

  /// The staff id behind a `team:<staffId>` session id; nil for any other id.
  static func staffId(of sessionId: String) -> String? {
    guard sessionId.hasPrefix(prefix) else { return nil }
    let id = String(sessionId.dropFirst(prefix.count))
    return isStaffId(id) ? id : nil
  }

  /// The Team tab is offered only when the desktop advertised cap 'team' (team mode on).
  static func isAvailable(caps: [String]) -> Bool { caps.contains("team") }
}
