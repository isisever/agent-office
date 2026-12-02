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
}

/// Pure grouping (names match exactly: the desktop sends each project the canonical group name) of the Office list, in the desktop Studio sidebar's order: ungrouped first, then each group in the
/// order the desktop listed it. `rows` is (id, group) in the order wanted inside a section. Without `groups` (an older
/// desktop) there is one flat section, so the list looks as before.
enum ProjectGrouping {
  /// `pins` maps a project id to its 1-based place in the desktop's pin order (cap 'pins'); pinned projects come first inside their section, in pin order.
  static func sections(rows: [(id: String, group: String?)], groups: [ProjectGroup], pins: [String: Int] = [:]) -> [ProjectSection] {
    func pinFirst(_ ids: [String]) -> [String] {
      let pinned = ids.filter { (pins[$0] ?? 0) > 0 }.sorted { (pins[$0] ?? 0) < (pins[$1] ?? 0) }
      return pinned + ids.filter { (pins[$0] ?? 0) <= 0 }
    }
    if groups.isEmpty { return rows.isEmpty ? [] : [ProjectSection(name: "", color: "", ids: pinFirst(rows.map { $0.id }))] }
    var free: [String] = []
    var by: [String: [String]] = [:]
    for r in rows {
      let g = r.group ?? ""
      if g.isEmpty || !groups.contains(where: { $0.name == g }) { free.append(r.id) } else { by[g, default: []].append(r.id) }
    }
    var out: [ProjectSection] = []
    if !free.isEmpty { out.append(ProjectSection(name: "", color: "", ids: pinFirst(free))) }
    for g in groups { if let ids = by[g.name] { out.append(ProjectSection(name: g.name, color: g.color, ids: pinFirst(ids))) } }
    return out
  }
}
