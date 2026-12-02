// Run: swiftc ios/AgentOfficeRemote/TranscriptMerge.swift ios/AgentOfficeRemote/ProjectGroups.swift ios/tests/main.swift -o /tmp/tm-tests && /tmp/tm-tests
import Foundation

var failures = 0
func check(_ name: String, _ got: TranscriptState, _ committed: String, _ partial: String) {
  if got.committed != committed || got.partial != partial {
    failures += 1
    print("FAIL \(name): got (\(got.committed) | \(got.partial)) want (\(committed) | \(partial))")
  } else { print("ok   \(name)") }
}
let m = TranscriptMerge.mergeTranscript

check("first partial", m("", "", "merhaba", false), "", "merhaba")
check("growing partial", m("", "merhaba", "merhaba nasılsın", false), "", "merhaba nasılsın")
check("revision keeps segment", m("", "hello wold", "hello world", false), "", "hello world")
check("typed prefix kept", m("note:", "", "buy milk", false), "note:", "buy milk")
check("reset after pause appends", m("", "merhaba nasılsın", "bugün hava", false), "merhaba nasılsın", "bugün hava")
check("shrunk partial that restarts", m("a", "uzun bir cümle", "yeni", false), "a uzun bir cümle", "yeni")
check("empty partial keeps text", m("", "merhaba", "", false), "", "merhaba")
check("final commits", m("", "merhaba", "merhaba dünya", true), "merhaba dünya", "")
check("final after reset commits both", m("", "ilk cümle", "ikinci", true), "ilk cümle ikinci", "")
check("segment after final", m("ilk", "", "ikinci", false), "ilk", "ikinci")
check("empty final no-op", m("x", "", "", true), "x", "")
check("display joins", m("a", "", "b", false), "a", "b")
if m("a", "b", "zzz", false).display != "a b zzz" { failures += 1; print("FAIL display") }
func checkSections(_ name: String, _ got: [ProjectSection], _ want: [ProjectSection]) {
  if got != want { failures += 1; print("FAIL \(name): got \(got) want \(want)") } else { print("ok   \(name)") }
}
let rows: [(id: String, group: String?)] = [("a", "Work"), ("b", nil), ("c", "play"), ("d", "Work"), ("e", "")]
let gs = [ProjectGroup(name: "play", color: "red"), ProjectGroup(name: "Work", color: "blue")]
checkSections("grouped: ungrouped first, desktop group order", ProjectGrouping.sections(rows: rows, groups: gs),
  [ProjectSection(name: "", color: "", ids: ["b", "e"]), ProjectSection(name: "play", color: "red", ids: ["c"]), ProjectSection(name: "Work", color: "blue", ids: ["a", "d"])])
checkSections("older desktop: flat list", ProjectGrouping.sections(rows: rows, groups: []),
  [ProjectSection(name: "", color: "", ids: ["a", "b", "c", "d", "e"])])
checkSections("pinned form their own leading section in pin order", ProjectGrouping.sections(rows: [("a", "g"), ("b", "g"), ("c", "g"), ("d", nil), ("e", nil)], groups: [ProjectGroup(name: "g", color: "")], pins: ["e": 1, "c": 2, "b": 3]),
  [ProjectSection(name: "", color: "", ids: ["e", "c", "b"], pinned: true), ProjectSection(name: "", color: "", ids: ["d"]), ProjectSection(name: "g", color: "", ids: ["a"])])
checkSections("pinned in a flat list", ProjectGrouping.sections(rows: [("a", nil), ("b", nil)], groups: [], pins: ["b": 1]), [ProjectSection(name: "", color: "", ids: ["b"], pinned: true), ProjectSection(name: "", color: "", ids: ["a"])])
checkSections("a group whose members are all pinned keeps its header (like the desktop)", ProjectGrouping.sections(rows: [("a", "g"), ("b", nil)], groups: [ProjectGroup(name: "g", color: "")], pins: ["a": 1]),
  [ProjectSection(name: "", color: "", ids: ["a"], pinned: true), ProjectSection(name: "", color: "", ids: ["b"]), ProjectSection(name: "g", color: "", ids: [])])
checkSections("empty", ProjectGrouping.sections(rows: [], groups: gs), [])
checkSections("unknown group falls to ungrouped", ProjectGrouping.sections(rows: [("x", "ghost")], groups: gs), [ProjectSection(name: "", color: "", ids: ["x"])])
let tr = [ProjectGroup(name: "İş", color: ""), ProjectGroup(name: "IOS", color: ""), ProjectGroup(name: "ışık", color: "")]
checkSections("Turkish letters match exactly", ProjectGrouping.sections(rows: [("1", "İş"), ("2", "IOS"), ("3", "ışık"), ("4", "iş")], groups: tr),
  [ProjectSection(name: "", color: "", ids: ["4"]), ProjectSection(name: "İş", color: "", ids: ["1"]), ProjectSection(name: "IOS", color: "", ids: ["2"]), ProjectSection(name: "ışık", color: "", ids: ["3"])])
// member rows of a ctl-members answer
let memberRaw: [[String: Any]] = [["id": "m1", "name": "Ada", "role": "UX Designer"], ["id": "m2", "name": "Linus"], ["id": "", "name": "x"], ["id": "m1", "name": "dup"], ["name": "no id"]]
let decodedMembers = MemberRow.decode(memberRaw)
if decodedMembers != [MemberRow(id: "m1", name: "Ada", role: "UX Designer"), MemberRow(id: "m2", name: "Linus", role: "")] { failures += 1; print("FAIL member rows: \(decodedMembers)") } else { print("ok   member rows") }
if !MemberRow.decode(nil).isEmpty { failures += 1; print("FAIL member rows nil") } else { print("ok   member rows nil") }
exit(failures == 0 ? 0 : 1)
