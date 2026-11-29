// Run: swiftc ios/AgentOfficeRemote/TranscriptMerge.swift ios/tests/main.swift -o /tmp/tm-tests && /tmp/tm-tests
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
exit(failures == 0 ? 0 : 1)
