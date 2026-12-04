import Foundation

/// Turns a written assistant reply into text a speech synthesizer can read: no markdown, code, links, paths or ids,
/// preferring a TL;DR or the first paragraph, capped at a sentence end. A port of the Mac's app/src/speech-normalize.js
/// (same rules, deterministic, no LLM call). Pure, so it is testable without UIKit.
enum SpeechText {
  static let maxChars = 600

  /// What to speak for a written reply: the preferred part, normalized and capped. "" when nothing speakable is left.
  static func normalize(_ text: String, cap: Int = maxChars) -> String {
    capAtSentence(clean(pick(text)), max: cap)
  }

  // MARK: regex helpers

  private static func re(_ pattern: String, _ opts: NSRegularExpression.Options = []) -> NSRegularExpression {
    // The patterns are constants, so a failure here is a programming error caught by the tests.
    try! NSRegularExpression(pattern: pattern, options: opts)
  }

  private static func sub(_ s: String, _ r: NSRegularExpression, _ template: String) -> String {
    r.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: template)
  }

  private static func sub(_ s: String, _ r: NSRegularExpression, _ f: (NSTextCheckingResult, NSString) -> String) -> String {
    let ns = s as NSString
    var out = "", last = 0
    for m in r.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
      out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
      out += f(m, ns)
      last = m.range.location + m.range.length
    }
    return out + ns.substring(from: last)
  }

  private static func group(_ m: NSTextCheckingResult, _ ns: NSString, _ i: Int) -> String {
    let r = m.range(at: i)
    return r.location == NSNotFound ? "" : ns.substring(with: r)
  }

  // MARK: patterns (order matters, as in the JS original)

  private static let steps: [(NSRegularExpression, String)] = [
    (re(#"</?say>"#, .caseInsensitive), ""),
    (re(#"```[\s\S]*?(?:```|$)"#), "\n"),
    (re(#"~~~[\s\S]*?(?:~~~|$)"#), "\n"),
    (re(#"`[^`\n]*`"#), " "),
    (re(#"!\[[^\]]*\]\([^)]*\)"#), " "),
    (re(#"\[([^\]]*)\]\([^)]*\)"#), "$1"),
    (re(#"\[([^\]]*)\]\[[^\]]*\]"#), "$1"),
    (re(#"<(https?://[^>]+)>"#, .caseInsensitive), " "),
    (re(#"\b(?:https?|ftp|file)://[^\s)>\]]+"#, .caseInsensitive), " "),
    (re(#"\bwww\.[^\s)>\]]+"#, .caseInsensitive), " "),
    (re(#"(^|[\s(])(?:~|\.{1,2})?/(?:[\w.@%+-]+/)+[\w.@%+-]*"#), "$1 "),
    (re(#"(^|[\s(])(?:\.{1,2}/)[\w.@%+-]+(?:/[\w.@%+-]+)*"#), "$1 "),
    (re(#"(^|[\s(])(?:[\w.@-]+/){1,}[\w@-]+\.[A-Za-z0-9]{1,6}\b"#), "$1 "),
    (re(#"(^|[\s(])[A-Za-z]:\\[^\s]*"#), "$1 "),
    (re(#"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"#, .caseInsensitive), " "),
  ]
  private static let hexId = re(#"\b[0-9a-f]{7,}\b"#, .caseInsensitive)
  private static let tableSep = re(#"^\s*\|?[\s:|-]{3,}\|?\s*$"#, .anchorsMatchLines)
  private static let tableRow = re(#"^\s*\|(.*)\|\s*$"#, .anchorsMatchLines)
  private static let heading = re(#"^\s{0,3}#{1,6}\s+(.*)$"#, .anchorsMatchLines)
  private static let quote = re(#"^\s*>\s?"#, .anchorsMatchLines)
  private static let bullet = re(#"^\s*(?:[-*+•]|\d+[.)])\s+(.*)$"#, .anchorsMatchLines)
  private static let numbered = re(#"^\s*\d+[.)]\s+"#)

  /// Bullets become sentences. A numbered line is only a list item inside a run of 2 or more list lines, so a lone
  /// "2. sürüm: hazır" keeps its number.
  private static func bulletsToSentences(_ s: String) -> String {
    let lines = s.components(separatedBy: "\n")
    func isList(_ l: String) -> Bool { bullet.firstMatch(in: l, range: NSRange(l.startIndex..., in: l)) != nil }
    return lines.enumerated().map { i, l in
      guard isList(l) else { return l }
      let isNumbered = numbered.firstMatch(in: l, range: NSRange(l.startIndex..., in: l)) != nil
      if isNumbered && !((i > 0 && isList(lines[i - 1])) || (i + 1 < lines.count && isList(lines[i + 1]))) { return l }
      return sub(l, bullet) { m, ns in
        sub(group(m, ns, 1).trimmingCharacters(in: .whitespaces), trailingPunct, "") + "."
      }
    }.joined(separator: "\n")
  }
  private static let emoji = re(#"[\p{Extended_Pictographic}\x{FE0E}\x{FE0F}\x{200D}]"#)
  private static let rule = re(#"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$"#, .anchorsMatchLines)
  private static let tail: [(NSRegularExpression, String)] = [
    (re(#"<[^>\n]+>"#), " "),
    (re(#"(\*\*|__|~~)"#), ""),
    (re(#"(^|[\s(])[*_]+|[*_]+(?=$|[\s).,;:!?])"#), "$1"),
    (re(#"[#>|`]+"#), " "),
    (re(#"\(\s*(?:see|bkz\.?|bak|e\.g\.)?\s*[,:;]?\s*\)"#, .caseInsensitive), " "),
  ]
  private static let trailingPunct = re(#"[.!?…;:,]+$"#)

  /// Remove code, markdown syntax, links, paths and ids; bullets become sentences; whitespace is collapsed.
  static func clean(_ text: String) -> String {
    var s = sub(text, re(#"\r\n?"#), "\n")
    for (r, t) in steps { s = sub(s, r, t) }
    s = sub(s, emoji, " ")
    s = sub(s, hexId) { m, ns in
      let h = ns.substring(with: m.range)
      let hasLetter = h.range(of: "[a-f]", options: [.regularExpression, .caseInsensitive]) != nil
      let hasDigit = h.range(of: "[0-9]", options: .regularExpression) != nil
      return hasLetter && hasDigit ? " " : h   // an id needs a digit and a letter: pure digits are numbers, pure letters are words ("defaced")
    }
    s = sub(s, tableSep, " ")
    s = sub(s, tableRow) { m, ns in
      group(m, ns, 1).split(separator: "|", omittingEmptySubsequences: false)
        .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: ", ") + "."
    }
    s = sub(s, heading, "$1.")
    s = sub(s, quote, "")
    s = bulletsToSentences(s)
    s = sub(s, rule, " ")
    for (r, t) in tail { s = sub(s, r, t) }
    s = sub(s, re(#"\s+([.,;:!?])"#), "$1")
    s = sub(s, re(#"([.!?])(?:\s*\.)+"#), "$1")
    s = sub(s, re(#"\s+"#), " ")
    return s.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private static let abbrev = re(#"\b(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|No|örn|vb|bkz)\.$"#, .caseInsensitive)
  private static let sentenceEnd = re(#"[.!?…](?=\s|$)"#)

  /// At most `max` characters, cut at a sentence end when one is late enough, else at a word with an ellipsis.
  static func capAtSentence(_ s: String, max: Int = maxChars) -> String {
    let ns = s as NSString
    if ns.length <= max { return s }
    let head = ns.substring(to: max) as NSString
    var stop = -1
    for m in sentenceEnd.matches(in: head as String, range: NSRange(location: 0, length: head.length)) {
      let upTo = head.substring(to: m.range.location + 1)
      if abbrev.firstMatch(in: upTo, range: NSRange(location: 0, length: (upTo as NSString).length)) == nil { stop = m.range.location }
    }
    if Double(stop) > Double(max) * 0.3 { return head.substring(to: stop + 1) }
    let sp = head.range(of: " ", options: .backwards).location
    let cut = head.substring(to: sp != NSNotFound && sp > 0 ? sp : max - 1)
    return sub(cut, re(#"[\s,;:]+$"#), "") + "…"
  }

  private static let tldr = re(#"^\s*(?:[*_#>\s-]*)(?:tl;?dr|özet|kısaca|in short|summary)\s*[*_]*\s*[:\-–—]\s*([\s\S]+?)(?:\n\s*\n|$)"#,
                               [.caseInsensitive, .anchorsMatchLines])
  private static let listStart = re(#"^(?:#{1,6}\s|[-*+•]\s|\d+[.)]\s|\||>)"#)

  /// The part of a reply worth speaking: a TL;DR / "Özet:" line when there is one, else the first paragraph when it is a
  /// real prose paragraph (not a heading, list, code fence or table), else the whole text.
  static func pick(_ text: String) -> String {
    let s = sub(text, re(#"\r\n?"#), "\n")
    let ns = s as NSString
    if let m = tldr.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) {
      let body = group(m, ns, 1)
      if clean(body).count >= 12 { return body }
    }
    let paras = re(#"\n\s*\n"#).stringByReplacingMatches(in: s, range: NSRange(location: 0, length: ns.length), withTemplate: "\u{0}")
      .split(separator: "\u{0}", omittingEmptySubsequences: false)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    if let first = paras.first(where: { !clean($0).isEmpty && !$0.hasPrefix("```") && !$0.hasPrefix("~~~") }),
       paras.count > 1, clean(first).count >= 20,
       listStart.firstMatch(in: first, range: NSRange(location: 0, length: (first as NSString).length)) == nil {
      return first
    }
    return s
  }
}
