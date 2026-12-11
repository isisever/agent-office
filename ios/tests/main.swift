// Run: swiftc ios/AgentOfficeRemote/TranscriptMerge.swift ios/AgentOfficeRemote/ProjectGroups.swift ios/AgentOfficeRemote/TeamModel.swift ios/AgentOfficeRemote/VoiceFallback.swift ios/AgentOfficeRemote/SpeechText.swift ios/AgentOfficeRemote/BusyResync.swift ios/AgentOfficeRemote/MeetingsModel.swift ios/AgentOfficeRemote/MeetingUploader.swift ios/tests/main.swift -o /tmp/tm-tests && /tmp/tm-tests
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
// MARK: Team tab (cap 'team')
func teamCheck(_ name: String, _ ok: Bool) { if ok { print("ok   \(name)") } else { failures += 1; print("FAIL \(name)") } }
teamCheck("team cap gating on", TeamIds.isAvailable(caps: ["ctl2", "team"]))
teamCheck("team cap gating off", !TeamIds.isAvailable(caps: ["ctl2", "members"]))
teamCheck("staff id valid", TeamIds.isStaffId("s-a1b2c3") && TeamIds.isStaffId("s-0123456789abcdef"))
teamCheck("staff id invalid", !TeamIds.isStaffId("s-abc") && !TeamIds.isStaffId("s-ABCDEF") && !TeamIds.isStaffId("x-a1b2c3") && !TeamIds.isStaffId("s-0123456789abcdef0"))
teamCheck("team session id", TeamIds.sessionId("s-a1b2c3") == "team:s-a1b2c3")
teamCheck("team session id parse", TeamIds.staffId(of: "team:s-a1b2c3") == "s-a1b2c3")
teamCheck("team session id rejects others", TeamIds.staffId(of: "p1") == nil && TeamIds.staffId(of: "team:bad") == nil)
let hash = String(repeating: "ab", count: 32)
let teamRows = TeamMember.decode([
  ["id": "s-a1b2c3", "name": "Ada", "role": "UX", "avatar": ["kind": "photo", "hash": hash], "lastPreview": ["text": "hi", "mine": true], "at": 1700000000000, "running": true],
  ["id": "s-d4e5f6", "name": "Linus", "avatar": ["kind": "mascot", "shape": "round", "color": "blue"]],
  ["id": "s-d4e5f6", "name": "Dup"],
  ["id": "bad", "name": "Bad"],
  ["id": "s-0a1b2c", "name": ""],
  ["id": "s-0a1b2d", "name": "NoAvatar", "avatar": NSNull()],
])
teamCheck("list decode keeps valid teamRows once", teamRows.map { $0.id } == ["s-a1b2c3", "s-d4e5f6", "s-0a1b2d"])
teamCheck("list decode fields", teamRows[0].role == "UX" && teamRows[0].preview == "hi" && teamRows[0].previewMine && teamRows[0].running && teamRows[0].at == 1700000000000 && teamRows[0].avatar == .photo(hash: hash))
teamCheck("list decode defaults", teamRows[1].role == "" && teamRows[1].preview == "" && !teamRows[1].running && teamRows[1].avatar == .mascot(shape: "round", color: "blue") && teamRows[2].avatar == nil)
teamCheck("empty list", TeamMember.decode(nil).isEmpty && TeamMember.decode([]).isEmpty)
teamCheck("bad avatar hash dropped", TeamAvatar.decode(["kind": "photo", "hash": "XYZ"]) == nil)
teamCheck("member session id", teamRows[0].sessionId == "team:s-a1b2c3")

// VoiceFallback: speak the transcript reply when ctl-voice never arrives
func vf(_ name: String, _ ok: Bool) { if !ok { failures += 1; print("FAIL \(name)") } else { print("ok   \(name)") } }
let vfOld = VoiceFallback.Entry(id: "a1", kind: "assistant", text: "old")
let vfNew = VoiceFallback.Entry(id: "a2", kind: "assistant", text: "  new reply ")
let vfKnown = VoiceFallback.assistantIds([vfOld])
vf("fallback speaks new assistant text", VoiceFallback.text(items: [vfOld, vfNew], known: vfKnown, projectStatus: "idle") == "new reply")
vf("fallback waits while working", VoiceFallback.text(items: [vfOld, vfNew], known: vfKnown, projectStatus: "working") == nil)
vf("fallback ignores old items", VoiceFallback.text(items: [vfOld], known: vfKnown, projectStatus: "idle") == nil)
vf("fallback ignores empty text", VoiceFallback.text(items: [VoiceFallback.Entry(id: "a3", kind: "assistant", text: " ")], known: vfKnown, projectStatus: nil) == nil)
vf("fallback needs idle: approval", VoiceFallback.text(items: [vfOld, vfNew], known: vfKnown, projectStatus: "approval") == nil)
vf("fallback needs idle: nil", VoiceFallback.text(items: [vfOld, vfNew], known: vfKnown, projectStatus: nil) == nil)
func vfSpeak(_ t: String) -> String? { VoiceFallback.text(items: [VoiceFallback.Entry(id: "z", kind: "assistant", text: t)], known: [], projectStatus: "idle") }
vf("fallback speaks only the say block", vfSpeak("<say>Done.</say>\n\nDetails here.") == "Done.")
vf("fallback strips stray tags", vfSpeak("Hello <say>there") == "Hello there")
vf("fallback strips an empty say block", vfSpeak("<say></say>Body") == "Body")
vf("fallback leaves plain text alone", vfSpeak("a < b") == "a < b")
vf("turn: no id from old Mac accepted", VoiceFallback.accepts(replyTurn: nil, current: "v1"))
vf("turn: match accepted", VoiceFallback.accepts(replyTurn: "v1", current: "v1"))
vf("turn: late reply of another turn ignored", !VoiceFallback.accepts(replyTurn: "v0", current: "v1"))
vf("turn: reply after turn cleared ignored", !VoiceFallback.accepts(replyTurn: "v1", current: nil))


// BusyResync and VoiceFallback.idleWithoutReply
let t0 = Date()
expect("busy: overdue ack expires", BusyResync.expired([("a", t0.addingTimeInterval(-9)), ("b", t0.addingTimeInterval(-2))], now: t0) == ["a"])
expect("busy: nothing pending", BusyResync.expired([], now: t0).isEmpty)
expect("busy: orphan keys dropped", BusyResync.orphanKeys(busy: ["send:p1", "stop:p2"], live: ["stop:p2"]) == ["send:p1"])
let known: Set<String> = ["a1"]
let old = [VoiceFallback.Entry(id: "a1", kind: "assistant", text: "old")]
expect("idle without reply: idle and nothing new", VoiceFallback.idleWithoutReply(items: old, known: known, projectStatus: "idle"))
expect("idle without reply: still working", !VoiceFallback.idleWithoutReply(items: old, known: known, projectStatus: "working"))
expect("idle without reply: new assistant message exists", !VoiceFallback.idleWithoutReply(items: old + [VoiceFallback.Entry(id: "a2", kind: "assistant", text: "new")], known: known, projectStatus: "idle"))
expect("idle gate: pre-send idle never opens it", !VoiceFallback.idleGateOpen(seenNonIdle: false, ackArrived: false))
expect("idle gate: seen working opens it", VoiceFallback.idleGateOpen(seenNonIdle: true, ackArrived: false))
expect("idle gate: ack arrived opens it", VoiceFallback.idleGateOpen(seenNonIdle: false, ackArrived: true))
expect("idle without reply: closed gate blocks", !VoiceFallback.idleWithoutReply(items: old, known: known, projectStatus: "idle", gateOpen: false))
let resumedAt = Date()
expect("resume grace: nothing expires right after resume", BusyResync.expired([("a", resumedAt.addingTimeInterval(-30))], now: resumedAt.addingTimeInterval(1), resumedAt: resumedAt).isEmpty)
expect("resume grace: expires after the grace", BusyResync.expired([("a", resumedAt.addingTimeInterval(-30))], now: resumedAt.addingTimeInterval(2.5), resumedAt: resumedAt) == ["a"])
expect("interruption: first one while waiting marks it", VoiceFallback.marksWaitingInterruption(waiting: true, interrupted: false, pendingListen: false))
expect("interruption: second one while paused does not", !VoiceFallback.marksWaitingInterruption(waiting: true, interrupted: true, pendingListen: false))
expect("interruption: not while a listen is pending", !VoiceFallback.marksWaitingInterruption(waiting: true, interrupted: false, pendingListen: true))
expect("interruption: not outside waiting", !VoiceFallback.marksWaitingInterruption(waiting: false, interrupted: false, pendingListen: false))
expect("scheduled listen: normal", VoiceFallback.scheduledListen(generationMatches: true, off: false, interrupted: false) == .listen)
expect("scheduled listen: interruption in the gap defers to recovery", VoiceFallback.scheduledListen(generationMatches: true, off: false, interrupted: true) == .deferToRecovery)
expect("scheduled listen: stale generation skips", VoiceFallback.scheduledListen(generationMatches: false, off: false, interrupted: true) == .skip)
expect("scheduled listen: voice off skips", VoiceFallback.scheduledListen(generationMatches: true, off: true, interrupted: false) == .skip)
// SpeechText: markdown-heavy replies must read as plain speech
func sp(_ s: String, cap: Int = 600) -> String { SpeechText.normalize(s, cap: cap) }
func noJunk(_ s: String) -> Bool { !s.contains("http") && !s.contains("://") && !s.contains("/Users") && !s.contains("`") && !s.contains("**") && !s.contains("](") }
let enRaw = "Done, the fix is live: see [the release notes](https://github.com/isisever/agent-office/releases/tag/v1.2.7) and https://example.com/a/b?x=1.\n\n- Edited `ios/AgentOfficeRemote/VoiceFallback.swift`\n- Commit 51becfe1a2 on main\n- Version 1.2.7 shipped\n\n```sh\nnpm test\n```"
let enOut = sp(enRaw)
expect("speech en: no urls/paths/code", noJunk(enOut) && !enOut.contains("51becfe1a2") && !enOut.contains("VoiceFallback.swift"))
expect("speech en: keeps link text", enOut.contains("Done, the fix is live"))
expect("speech en: first paragraph preferred", !enOut.contains("Version") && !enOut.contains("npm"))
let trRaw = "## Özet\n\n**Tamamlandı**: değişiklikler https://github.com/isisever/agent-office/pull/42 adresinde ve /Users/savas/Documents/Projects/agent-office/app/src/main.js dosyasında.\n\n- İlk madde\n- İkinci madde"
let trOut = sp(trRaw)
expect("speech tr: no urls/paths/markup", noJunk(trOut) && !trOut.contains("main.js") && !trOut.contains("#"))
expect("speech tr: keeps words", trOut.contains("Tamamlandı"))
expect("speech: bullets become sentences", sp("- first item\n- second item;\n- third") == "first item. second item. third.")
expect("speech: version numbers survive", sp("Upgraded to 1.2.7 today") == "Upgraded to 1.2.7 today")
expect("speech: long digit runs stay, hashes go", sp("Order 12345678 and 8f3a9c1d2e done") == "Order 12345678 and done")
expect("speech: link text kept", sp("Open [the docs](https://x.io/docs) now") == "Open the docs now")
expect("speech: uuid dropped", !sp("id 123e4567-e89b-12d3-a456-426614174000 ok").contains("123e"))
expect("speech: TL;DR preferred", sp("Long intro here that goes on.\n\nTL;DR: shipped the fix to production.\n\nMore detail.") == "shipped the fix to production.")
expect("speech: ozet preferred", sp("Uzun giriş yazısı burada.\n\nÖzet: düzeltme yayınlandı ve test edildi.\n\nDetaylar.") == "düzeltme yayınlandı ve test edildi.")
expect("speech: unclosed fence dropped", sp("Before the code.\n\n```js\nconst a = 1;").hasPrefix("Before the code."))
let longText = (0..<80).map { "Sentence number \($0) is here." }.joined(separator: " ")
let capped = sp(longText)
expect("speech: capped at a sentence end", capped.count <= 600 && capped.hasSuffix("."))
expect("speech: custom cap", sp(longText, cap: 100).count <= 100)
expect("speech: empty stays empty", sp("```\ncode only\n```") == "")
expect("speech: letters-only hex word survives", sp("The defaced page and a bad deadbeef idea") == "The defaced page and a bad deadbeef idea")
expect("speech: emoji and joiners stripped", sp("Done \u{2705} shipped \u{1F468}\u{200D}\u{1F4BB} \u{2764}\u{FE0F} now.") == "Done shipped now.")
expect("speech: lone numbered line keeps its number", sp("2. sürüm: hazır") == "2. sürüm: hazır")
expect("speech: numbered run becomes sentences", sp("1. first\n2. second") == "first. second.")
expect("speakable: no say normalizes", VoiceFallback.speakable("See https://a.io/x for **details**.") == "See for details.")
expect("speakable: say block wins", VoiceFallback.speakable("<say>Hello there</say> https://a.io") == "Hello there")

// Meetings (phone): chunk naming, resume offsets, paging
expect("meet: chunk name", MeetingLogic.chunkName(1) == "chunk-0001.m4a" && MeetingLogic.chunkName(123) == "chunk-0123.m4a")
expect("meet: chunk index round trip", MeetingLogic.chunkIndex(fromName: "chunk-0042.m4a") == 42 && MeetingLogic.chunkIndex(fromName: "meta.json") == nil && MeetingLogic.chunkIndex(fromName: "chunk-0000.m4a") == nil)
expect("meet: phone mid", MeetingLogic.isPhoneMid(MeetingLogic.newMid()) && !MeetingLogic.isPhoneMid("p-../x") && !MeetingLogic.isPhoneMid("m-20260101-000000-abcd"))
expect("meet: resume at have", MeetingLogic.resumeOffset(have: 4096, size: 10000) == 4096)
expect("meet: resume past the file restarts", MeetingLogic.resumeOffset(have: 20000, size: 10000) == 0 && MeetingLogic.resumeOffset(have: nil, size: 10) == 0 && MeetingLogic.resumeOffset(have: -1, size: 10) == 0)
let fr = MeetingLogic.dataFrames(size: 70000, from: 32768)
expect("meet: frames from offset", fr.count == 2 && fr[0].off == 32768 && fr[0].len == 32768 && fr[1].off == 65536 && fr[1].len == 4464)
expect("meet: no frames when complete", MeetingLogic.dataFrames(size: 100, from: 100).isEmpty)
expect("meet: progress clamps", MeetingLogic.progress(sentBytes: 5, totalBytes: 10) == 0.5 && MeetingLogic.progress(sentBytes: 50, totalBytes: 10) == 1 && MeetingLogic.progress(sentBytes: 1, totalBytes: 0) == 0)
var pg = PagedParts()
expect("meet: page 1", pg.add(cursor: 0, data: [1, 2], next: 2, last: false) && pg.next == 2)
expect("meet: duplicate page ignored", !pg.add(cursor: 0, data: [1, 2], next: 2, last: false) && pg.items.count == 2)
expect("meet: out of order page ignored", !pg.add(cursor: 5, data: [9], next: nil, last: true))
expect("meet: last page completes", pg.add(cursor: 2, data: [3], next: nil, last: true) && pg.isComplete && pg.items.count == 3)
expect("meet: timer", MeetingLogic.timer(3725) == "01:02:05")

// MARK: meetings upload gaps and crash recovery
func expect(_ name: String, _ cond: Bool) { if cond { print("ok   \(name)") } else { failures += 1; print("FAIL \(name)") } }
expect("contiguous full", MeetingLogic.contiguousCount([1, 2, 3]) == 3)
expect("contiguous gap", MeetingLogic.contiguousCount([1, 2, 4]) == 2)
expect("contiguous none", MeetingLogic.contiguousCount([2, 3]) == 0)
expect("mac forgot: have 0", MeetingLogic.macForgotChunk(have: 0, size: 10))
expect("mac forgot: have size", !MeetingLogic.macForgotChunk(have: 10, size: 10))

let tmid = MeetingLogic.newMid()
func put(_ i: Int, _ bytes: Int) { try? Data(count: bytes).write(to: MeetingStore.dir(tmid).appendingPathComponent(MeetingLogic.chunkName(i))) }
func names() -> [Int] { MeetingStore.chunks(tmid).map { $0.index } }
var lm = LocalMeeting(mid: tmid, title: "t", createdAt: 1, finished: true)
MeetingStore.save(lm)
put(1, 5); put(2, 0); put(3, 7); put(4, 9)
lm.chunksDone = [1]
MeetingStore.compact(&lm)
expect("compact drops empty and renumbers", names() == [1, 2, 3])
expect("compact keeps confirmed prefix", lm.chunksDone == [1])
// a confirmed chunk behind a gap: nothing is renumbered
put(5, 0); lm.chunksDone = [1, 2, 3, 5]; try? FileManager.default.removeItem(at: MeetingStore.dir(tmid).appendingPathComponent(MeetingLogic.chunkName(3)))
put(5, 4)
MeetingStore.compact(&lm)
expect("compact leaves gap behind confirmed chunk", names() == [1, 2, 4, 5] || names() == [1, 2, 5])

// crash recovery: unreadable open chunk dropped, meeting finished
let cmid = MeetingLogic.newMid()
var cm = LocalMeeting(mid: cmid, title: "crash", createdAt: 2); cm.openChunk = 2
MeetingStore.save(cm)
try? Data(count: 5).write(to: MeetingStore.dir(cmid).appendingPathComponent(MeetingLogic.chunkName(1)))
try? Data(count: 5).write(to: MeetingStore.dir(cmid).appendingPathComponent(MeetingLogic.chunkName(2)))
MeetingStore.recoverCrashed(probe: { $0.lastPathComponent == MeetingLogic.chunkName(1) ? 300 : nil })
let rec = MeetingStore.load().first { $0.mid == cmid }
expect("recovery finishes meeting", rec?.finished == true && rec?.openChunk == nil)
expect("recovery drops unreadable open chunk", MeetingStore.chunks(cmid).map { $0.index } == [1])
expect("recovery sets duration", rec?.durationMs == 300_000)
MeetingStore.remove(tmid); MeetingStore.remove(cmid)
exit(failures == 0 ? 0 : 1)
