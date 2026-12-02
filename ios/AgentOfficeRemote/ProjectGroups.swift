import Foundation

/// A group as the desktop sends it: a name and a color id ("" = none).
struct ProjectGroup: Equatable {
  var name: String
  var color: String
}

/// One section of the Office list: a group header (name "" = ungrouped, no header) and its projects.
struct ProjectSection: Equatable {
  var name: String
  var color: String
  var ids: [String]
  /// The leading "Pinned" section (its own header, the projects leave their group).
  var pinned: Bool = false
}

/// Pure grouping (names match exactly: the desktop sends each project the canonical group name) of the Office list, in the desktop Studio sidebar's order: ungrouped first, then each group in the
/// order the desktop listed it. `rows` is (id, group) in the order wanted inside a section. Without `groups` (an older
/// desktop) there is one flat section, so the list looks as before.
enum ProjectGrouping {
  /// `pins` maps a project id to its 1-based place in the desktop's pin order (cap 'pins'); pinned projects form one leading section (`pinned: true`, in pin order) and leave their group.
  static func sections(rows: [(id: String, group: String?)], groups: [ProjectGroup], pins: [String: Int] = [:]) -> [ProjectSection] {
    let pinnedIds = rows.enumerated().filter { (pins[$0.element.id] ?? 0) > 0 }
      .sorted { (pins[$0.element.id] ?? 0, $0.offset) < (pins[$1.element.id] ?? 0, $1.offset) }.map { $0.element.id }
    let rest = rows.filter { (pins[$0.id] ?? 0) <= 0 }
    var out: [ProjectSection] = []
    if !pinnedIds.isEmpty { out.append(ProjectSection(name: "", color: "", ids: pinnedIds, pinned: true)) }
    return out + plainSections(rows: rest, groups: groups, keep: Set(rows.compactMap { $0.group }))
  }

  /// `keep` = group names that have members even when all are pinned: like the desktop, such a group keeps its (empty) header.
  private static func plainSections(rows: [(id: String, group: String?)], groups: [ProjectGroup], keep: Set<String> = []) -> [ProjectSection] {
    if groups.isEmpty { return rows.isEmpty ? [] : [ProjectSection(name: "", color: "", ids: rows.map { $0.id })] }
    var free: [String] = []
    var by: [String: [String]] = [:]
    for r in rows {
      let g = r.group ?? ""
      if g.isEmpty || !groups.contains(where: { $0.name == g }) { free.append(r.id) } else { by[g, default: []].append(r.id) }
    }
    var out: [ProjectSection] = []
    if !free.isEmpty { out.append(ProjectSection(name: "", color: "", ids: free)) }
    for g in groups { if let ids = by[g.name] { out.append(ProjectSection(name: g.name, color: g.color, ids: ids)) } else if keep.contains(g.name) { out.append(ProjectSection(name: g.name, color: g.color, ids: [])) } }
    return out
  }
}

/// One team member the "New message" screen can start a session as (cap 'members'; ctl-members answer rows).
struct MemberRow: Identifiable, Equatable {
  let id: String
  let name: String
  let role: String   // "" when the member has none
  var busy: Bool? = nil   // the member's desk is working; nil when the desktop does not say (older Mac)

  /// Decodes the `members` array of a ctl-members answer; rows without an id or a name are dropped, a repeated id is kept once.
  static func decode(_ raw: Any?) -> [MemberRow] {
    var seen = Set<String>()
    var out: [MemberRow] = []
    for case let row as [String: Any] in (raw as? [Any]) ?? [] {
      guard let id = row["id"] as? String, !id.isEmpty, let name = row["name"] as? String, !name.isEmpty, seen.insert(id).inserted else { continue }
      out.append(MemberRow(id: id, name: name, role: (row["role"] as? String) ?? "", busy: row["busy"] as? Bool))
    }
    return out
  }
}
