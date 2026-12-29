import SwiftUI

/// One project of a linked machine (`ctl-machines` rows).
struct LinkedProject: Identifiable, Equatable {
  let id: String
  let name: String
  let state: String
}

/// Another office the Mac is linked to (cap 'machines').
struct LinkedMachine: Identifiable, Equatable {
  let id: String
  let name: String
  let online: Bool
  let projects: [LinkedProject]

  static func decode(_ raw: Any?) -> [LinkedMachine] {
    ((raw as? [Any]) ?? []).compactMap { item in
      guard let m = item as? [String: Any], let id = m["id"] as? String else { return nil }
      let projects = ((m["projects"] as? [Any]) ?? []).compactMap { row -> LinkedProject? in
        guard let p = row as? [String: Any], let pid = p["id"] as? String, let name = p["name"] as? String else { return nil }
        return LinkedProject(id: pid, name: name, state: p["state"] as? String ?? "")
      }
      return LinkedMachine(id: id, name: m["name"] as? String ?? "", online: m["online"] as? Bool ?? false, projects: projects)
    }
  }
}

/// The linked machines under the Office list; a project of an online machine takes a task.
struct MachinesSection: View {
  @ObservedObject var link: WorkletModel
  @State private var target: Target?

  struct Target: Identifiable {
    let machine: LinkedMachine
    let project: LinkedProject
    var id: String { machine.id + project.id }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      ForEach(link.machines) { m in
        HStack {
          Circle().fill(m.online ? Color.green : Theme.muted).frame(width: 8, height: 8)
          Text(m.name).font(.headline)
          Spacer()
          Text(m.online ? "Online" : "Offline").font(.footnote).foregroundStyle(.secondary)
        }
        ForEach(m.projects) { p in
          Button { target = Target(machine: m, project: p) } label: {
            HStack { Text(p.name); Spacer(); Image(systemName: "paperplane") }.padding(.vertical, Space.s)
          }
          .buttonStyle(.plain)
          .disabled(!m.online || !link.isOnline)
        }
      }
    }
    .sheet(item: $target) { t in MachineTaskSheet(link: link, target: t) }
  }
}

struct MachineTaskSheet: View {
  @ObservedObject var link: WorkletModel
  let target: MachinesSection.Target
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""
  @State private var requestId: String?

  private var result: String? { requestId.flatMap { link.machineSendResult[$0] } }

  var body: some View {
    NavigationStack {
      Form {
        TextField("Task", text: $text, axis: .vertical).lineLimit(3...10)
        if result == "done" { Text("Sent") }
        else if result == "queued" { Text("Queued on the other machine") }
        else if let reason = result { Text("Not sent: \(reason)").foregroundStyle(.red) }
      }
      .navigationTitle(target.project.name)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Send") { requestId = link.sendToMachine(target.machine.id, project: target.project.id, text: text) }
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !link.isOnline || result == "done" || result == "queued")
        }
      }
    }
  }
}
