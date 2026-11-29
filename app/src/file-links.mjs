// Studio chat file links: absolute paths in assistant text become usable (open, show in Finder, copy, a file card).
// Pure (no Electron, no fs); the main process applies the policy to a real stat, the renderer decorates the DOM.
// Tested in test/file-links.test.mjs.

const TRAIL = /[.,;:!?)\]}'"”’»>]+$/;
// A path starts at "/", "~/" or a drive ("C:\" / "C:/"); it ends at whitespace or a quote/bracket char.
// Never glued to a word, another path or a URL ("https://x" has ":" before "//").
const PLAIN = /(?<![\w/.:~\\-])(?:~\/|\/(?=[^\s/])|[A-Za-z]:[\\/])[^\s`"<>|*?]*/g;
const WHOLE = /^(?:~\/|\/|[A-Za-z]:[\\/])\S/;

/** Extensions that get a file card under the message. */
export const CARD_EXT = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'png', 'jpg', 'jpeg', 'zip', 'md', 'html']);
/** Never opened by the app: only "Show in Finder". */
export const NEVER_OPEN_EXT = new Set([
  'app', 'command', 'sh', 'bash', 'zsh', 'fish', 'csh', 'ksh', 'exe', 'bat', 'cmd', 'com', 'msi', 'scr', 'ps1', 'psm1', 'vbs', 'vbe', 'wsf', 'wsh',
  'js', 'jse', 'mjs', 'cjs', 'py', 'pyc', 'pl', 'rb', 'php', 'jar', 'class', 'scpt', 'scptd', 'applescript', 'workflow', 'action', 'pkg', 'mpkg', 'dmg',
  'terminal', 'tool', 'run', 'appimage', 'desktop', 'lnk', 'reg', 'inf', 'dll', 'so', 'dylib', 'apk', 'url', 'webloc', 'inetloc', 'service', 'prefpane', 'saver', 'plugin',
]);

/** Lower-case extension of the last path segment ('' when none). @param {string} p */
export function extOf(p) {
  const name = baseName(p);
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}
/** The last segment of a posix or Windows path. @param {string} p */
export function baseName(p) {
  const s = String(p).replace(/[\\/]+$/, '');
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
}

/** @param {string} s */
function trimTrail(s) {
  let out = s.replace(TRAIL, '');
  // a closing bracket that belongs to the name ("report (final)") stays when it is balanced
  const open = (out.match(/\(/g) || []).length, close = (out.match(/\)/g) || []).length;
  if (open > close && s.startsWith(out) && s[out.length] === ')') out += ')';
  return out;
}

/**
 * The whole text of an inline code span as a path (spaces and quotes allowed), or null.
 * @param {string} text @returns {string | null}
 */
export function codePath(text) {
  const s = String(text).trim();
  if (!s || s.length > 1024 || /[\n\r\0]/.test(s) || !WHOLE.test(s)) return null;
  if (/^\/\//.test(s)) return null;
  return s;
}

/**
 * Absolute paths in running text (no backticks): they end at whitespace, trailing punctuation is not part of them.
 * @param {string} text @returns {{ start: number, end: number, path: string }[]}
 */
export function findPaths(text) {
  const s = String(text);
  /** @type {{ start: number, end: number, path: string }[]} */
  const out = [];
  PLAIN.lastIndex = 0;
  let m;
  while ((m = PLAIN.exec(s))) {
    const path = trimTrail(m[0]);
    if (path.length < 2 || path.length > 1024 || /^[A-Za-z]:[\\/]?$/.test(path) || path === '~/') continue;
    out.push({ start: m.index, end: m.index + path.length, path });
  }
  return out;
}

/**
 * Splits text into plain parts and path parts, in order. @param {string} text
 * @returns {({ text: string } | { path: string, text: string })[]}
 */
export function splitPaths(text) {
  const s = String(text);
  const parts = [];
  let at = 0;
  for (const f of findPaths(s)) {
    if (f.start > at) parts.push({ text: s.slice(at, f.start) });
    parts.push({ path: f.path, text: s.slice(f.start, f.end) });
    at = f.end;
  }
  if (at < s.length) parts.push({ text: s.slice(at) });
  return parts;
}

/**
 * What the app may do with a path that exists. executable: the file has an exec bit (posix).
 * @param {string} path @param {{ kind: 'file' | 'dir', executable?: boolean }} info
 * @returns {{ open: boolean, reveal: true, card: boolean }}
 */
export function policy(path, info) {
  const ext = extOf(path);
  if (info.kind === 'dir') return { open: !NEVER_OPEN_EXT.has(ext), reveal: true, card: false };   // a .app bundle is a folder: Finder only
  const card = CARD_EXT.has(ext);
  if (NEVER_OPEN_EXT.has(ext)) return { open: false, reveal: true, card: false };
  if (!card && (ext === '' || info.executable)) return { open: false, reveal: true, card: false };   // no extension: could be a program
  if (card && info.executable) return { open: false, reveal: true, card: false };
  return { open: true, reveal: true, card };
}

/** File size for a card: "12 B", "3.4 KB", "1.2 MB". @param {number} n */
export function sizeText(n) {
  if (!(n >= 0)) return '';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}
