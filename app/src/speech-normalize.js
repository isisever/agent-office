// Speech normalizer (pure, no Electron; tested with node --test app/test/speech-normalize.test.cjs).
// Turns a written assistant reply into text a text-to-speech voice can read: no markdown, code, links, paths or ids,
// preferring a TL;DR or the first paragraph, capped at a sentence end. Deterministic, no LLM call.
'use strict';

const SPEECH_MAX = 600;

const ABBREV = /\b(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|No|örn|vb|vs|bkz)\.$/i;

const LIST_LINE = /^\s*(?:[-*+•]|\d+[.)])\s+/;
/** A numbered line is a list item only inside a run of 2 or more list lines; alone ("2. sürüm") its number stays. */
function numberedItems(s) {
  const lines = s.split('\n');
  const isList = lines.map((l) => LIST_LINE.test(l));
  return lines.map((l, i) => (/^\s*\d+[.)]\s+/.test(l) && (isList[i - 1] || isList[i + 1])
    ? `${l.replace(/^\s*\d+[.)]\s+/, '').trim().replace(/[.!?…;:,]+$/, '')}.` : l)).join('\n');
}

/** Remove code, markdown syntax, links, paths and ids; bullets become sentences; whitespace is collapsed. */
function normalizeSpeech(text) {
  let s = String(text ?? '').replace(/\r\n?/g, '\n');
  s = s.replace(/<\/?say>/gi, '')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')              // fenced code (an unclosed fence runs to the end)
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, '\n')
    .replace(/`[^`\n]*`/g, ' ')                           // inline code
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')                // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')              // links: keep the text, drop the target
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<(https?:\/\/[^>]+)>/gi, ' ')
    .replace(/\b(?:https?|ftp|file):\/\/[^\s)>\]]+/gi, ' ')   // bare URLs
    .replace(/\bwww\.[^\s)>\]]+/gi, ' ')
    .replace(/(^|[\s(])(?:~|\.{1,2})?\/(?:[\w.@%+-]+\/)+[\w.@%+-]*/g, '$1 ')   // absolute and ~/ paths
    .replace(/(^|[\s(])(?:\.{1,2}\/)[\w.@%+-]+(?:\/[\w.@%+-]+)*/g, '$1 ')      // ./relative paths
    .replace(/(^|[\s(])(?:[\w.@-]+\/){1,}[\w@-]+\.[A-Za-z0-9]{1,6}\b/g, '$1 ')  // src/dir/file.ext
    .replace(/(^|[\s(])[A-Za-z]:\\[^\s]*/g, '$1 ')        // Windows paths
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/\b[0-9a-f]{7,}\b/gi, (m) => (/\d/.test(m) && /[a-f]/i.test(m) ? ' ' : m))   // hex hashes and ids need a digit and a letter: plain numbers and words like "defaced" stay
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ' ')          // table separator rows
    .replace(/^\s*\|(.*)\|\s*$/gm, (_, row) => row.split('|').map((c) => c.trim()).filter(Boolean).join(', ') + '.')   // table rows read as one clause
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1.')           // headings become short sentences
    .replace(/^\s*>\s?/gm, '');
  s = numberedItems(s)
  s = s.replace(/^\s*[-*+•]\s+(.*)$/gm, (_, item) => `${item.trim().replace(/[.!?…;:,]+$/, '')}.`)   // bullets become sentences
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{FE0E}\u200D]/gu, ' ')   // emoji and pictographs
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
    .replace(/<[^>\n]+>/g, ' ')                           // stray html
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/(^|[\s(])[*_]+|[*_]+(?=$|[\s).,;:!?])/g, '$1')
    .replace(/[#>|`]+/g, ' ')
    .replace(/\(\s*(?:see|bkz\.?|bak|e\.g\.)?\s*[,:;]?\s*\)/gi, ' ');
  return s.replace(/\s+([.,;:!?])/g, '$1').replace(/([.!?])(?:\s*\.)+/g, '$1').replace(/\s+/g, ' ').trim();
}

/** At most `max` characters, cut at a sentence end when one is late enough, else at a word with an ellipsis. */
function capAtSentence(s, max = SPEECH_MAX) {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  let stop = -1;
  for (const m of head.matchAll(/[.!?…](?=\s|$)/g)) {
    if (!ABBREV.test(head.slice(0, m.index + 1))) stop = m.index;
  }
  if (stop > max * 0.3) return head.slice(0, stop + 1);
  const sp = head.lastIndexOf(' ');
  return `${head.slice(0, sp > 0 ? sp : max - 1).replace(/[\s,;:]+$/, '')}…`;
}

const TLDR_RE = /^\s*(?:[*_#>\s-]*)(?:tl;?dr|özet|kısaca|in short|summary)\s*[*_]*\s*[:\-–—]\s*([\s\S]+?)(?:\n\s*\n|$)/im;

/**
 * The part of a reply worth speaking: a TL;DR / "Özet:" line when there is one, else the first paragraph when it is a
 * real prose paragraph (not a heading, list, code fence or table), else the whole text.
 */
function pickSpoken(text) {
  const s = String(text ?? '').replace(/\r\n?/g, '\n');
  const t = TLDR_RE.exec(s);
  if (t && normalizeSpeech(t[1]).length >= 12) return t[1];
  const paras = s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const first = paras.find((p) => normalizeSpeech(p).length > 0 && !/^(```|~~~)/.test(p));
  if (first && !/^(?:#{1,6}\s|[-*+•]\s|\d+[.)]\s|\||>)/.test(first) && paras.length > 1 && normalizeSpeech(first).length >= 20) return first;
  return s;
}

/** What to speak for a written reply: the preferred part, normalized and capped. '' when nothing speakable is left. */
function spokenSummary(text, max = SPEECH_MAX) {
  return capAtSentence(normalizeSpeech(pickSpoken(text)), max);
}

module.exports = { SPEECH_MAX, normalizeSpeech, capAtSentence, pickSpoken, spokenSummary };
