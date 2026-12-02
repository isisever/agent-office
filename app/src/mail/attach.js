// Mail attachments (contract v3.85): the paths a model names in mail_draft are checked in the main process; only the
// paths (with name and size for display) are stored in the outbox, and the bytes are read at send time, after the
// same checks run again. Pure apart from the fs it is given, so it is tested with a temp folder.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const FILE_MAX = 20 * 1024 * 1024;
const TOTAL_MAX = 25 * 1024 * 1024;
const COUNT_MAX = 10;

/** Folders (relative to home) and name prefixes a mail attachment may never come from. */
function blockedRoots(home, userData) {
  const lib = path.join(home, 'Library');
  return {
    dirs: [
      ...['.ssh', '.aws', '.azure', '.gnupg', '.kube', '.docker', '.password-store', '.codex', '.mozilla', path.join('.config', 'gh'), path.join('.config', 'gcloud'),
        ...['google-chrome', 'chromium', 'BraveSoftware', 'microsoft-edge', 'vivaldi', 'opera'].map((b) => path.join('.config', b))].map((d) => path.join(home, d)),
      path.join(lib, 'Keychains'), path.join(lib, 'Cookies'),
      ...['Google/Chrome', 'BraveSoftware', 'Firefox', 'Microsoft Edge', 'Chromium', 'Arc'].map((d) => path.join(lib, 'Application Support', d)),
      path.join(lib, 'Safari'),
      ...(userData ? [userData] : []), path.join(lib, 'Application Support', 'Agent Office'),
    ],
    homePrefixes: [path.join(home, '.claude'), path.join(home, '.netrc'), path.join(home, '.git-credentials'), path.join(home, '.npmrc'), path.join(home, '.pgpass'),
      ...['.bash_history', '.zsh_history', '.sh_history', '.python_history', '.node_repl_history', '.psql_history', '.mysql_history', '.rediscli_history', '.lesshst'].map((n) => path.join(home, n))],
  };
}

// macOS and Windows volumes are usually case-insensitive: compare lowercased there so ~/.SSH cannot slip past
const CI = process.platform === 'darwin' || process.platform === 'win32';
const fold = (p) => (CI ? p.toLowerCase() : p);
const inside = (child, dir) => { const c = fold(child); const d = fold(dir); return c === d || c.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };
// a secret-bearing file name (.env, .env.local, id_rsa...) is refused wherever it lives
const SECRET_NAME = /^(\.env(\..*)?|\.envrc|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|kdbx))$/i;

/**
 * @param {unknown} list absolute paths
 * @param {{ home?: string, userData?: string, fsImpl?: typeof fs }} [opt]
 * @returns {{ attachments?: { path: string, name: string, size: number, dev: number, ino: number }[], error?: string, detail?: string }}
 */
function validateAttachments(list, opt = {}) {
  if (list == null) return { attachments: [] };
  if (!Array.isArray(list)) return { error: 'attachment' };
  if (list.length > COUNT_MAX) return { error: 'attachment-count' };
  const f = opt.fsImpl || fs;
  const rp = (p) => (f.realpathSync.native || f.realpathSync)(p);   // .native gives the on-disk case
  const home = rp(opt.home || os.homedir());
  const block = blockedRoots(home, opt.userData);
  const seen = new Set();
  const out = [];
  let total = 0;
  for (const raw of list) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw) || raw.includes('\0')) return { error: 'attachment-path' };
    let real;
    try { real = rp(raw); } catch { return { error: 'attachment-missing', detail: path.basename(raw) }; }
    if (block.dirs.some((d) => inside(real, d)) || block.homePrefixes.some((p) => fold(real).startsWith(fold(p))) || SECRET_NAME.test(path.basename(real))) return { error: 'attachment-blocked', detail: path.basename(real) };
    let st;
    try { st = f.statSync(real); } catch { return { error: 'attachment-missing', detail: path.basename(real) }; }
    if (!st.isFile()) return { error: 'attachment-not-file', detail: path.basename(real) };
    // a hard link can point at a blocked file under an innocent name: refuse any file with more than one link
    if (st.nlink > 1) return { error: 'attachment-blocked', detail: path.basename(real) };
    if (st.size > FILE_MAX) return { error: 'attachment-too-large', detail: path.basename(real) };
    if (seen.has(real)) continue;
    seen.add(real);
    total += st.size;
    if (total > TOTAL_MAX) return { error: 'attachment-total' };
    out.push({ path: real, name: path.basename(real).replace(/[\r\n"\\]/g, '_'), size: st.size, dev: st.dev, ino: st.ino });
  }
  return { attachments: out };
}

/**
 * Reads the stored attachments for sending: validated again, then the bytes.
 * @returns {{ files?: { name: string, size: number, data: Buffer }[], error?: string, detail?: string }}
 */
function readAttachments(stored, opt = {}) {
  const v = validateAttachments((stored || []).map((a) => a.path), opt);
  if (v.error) return v;
  // the path must still resolve to exactly what the person approved (a swapped parent symlink changes the real path)
  const wasBy = new Map();
  for (const was of stored || []) if (was && typeof was.path === 'string') wasBy.set(was.path, was);
  for (const a of v.attachments) if (!wasBy.has(a.path)) return { error: 'attachment-changed', detail: a.name };
  const f = opt.fsImpl || fs;
  // open without following a final symlink, then fstat and read the SAME descriptor: the file cannot be swapped between check and read
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const files = [];
  for (const a of v.attachments) {
    let fd;
    try {
      fd = f.openSync(a.path, flags);
      const st = f.fstatSync(fd);
      if (!st.isFile()) return { error: 'attachment-not-file', detail: a.name };
      if (st.nlink > 1) return { error: 'attachment-blocked', detail: a.name };
      // the descriptor must be the very file recorded when the draft was made (device and inode), not a swapped one
      const was = wasBy.get(a.path);
      if (was && was.ino !== undefined && (String(was.dev) !== String(st.dev) || String(was.ino) !== String(st.ino))) return { error: 'attachment-changed', detail: a.name };
      if (st.size > FILE_MAX) return { error: 'attachment-too-large', detail: a.name };
      const data = f.readFileSync(fd);
      if (data.length > FILE_MAX) return { error: 'attachment-too-large', detail: a.name };
      files.push({ name: a.name, size: data.length, data });
    } catch { return { error: 'attachment-missing', detail: a.name }; } finally { if (fd !== undefined) try { f.closeSync(fd); } catch { /* already closed */ } }
  }
  return { files };
}

const BODY_FILE_CHARS = 200000;                 // the body's own character cap (guard DRAFT_BODY_FILE_MAX)
const BODY_FILE_MAX = BODY_FILE_CHARS * 4;      // bytes: 200,000 characters of 4-byte UTF-8 would still fit (800 KB)

/**
 * The text of a mail body kept in a file (mail_draft body_file): the same path checks as an attachment (absolute,
 * regular file, no secrets folders), read here so the model never has to copy a long text into a tool call. The file
 * is opened without following a symlink and read from the SAME descriptor that was fstat-checked (no swap between
 * check and read); invalid UTF-8 and binary content are refused.
 * @returns {{ text?: string, error?: string, detail?: string }}
 */
function readBodyFile(file, opt = {}) {
  if (typeof file !== 'string') return { error: 'attachment-path' };
  const v = validateAttachments([file], opt);
  if (v.error) return { error: v.error === 'attachment-too-large' ? 'body-file' : v.error, ...(v.detail ? { detail: v.detail } : {}) };
  const a = v.attachments[0];
  if (a.size > BODY_FILE_MAX) return { error: 'body-file', detail: a.name };
  const f = opt.fsImpl || fs;
  let fd;
  try {
    fd = f.openSync(a.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const st = f.fstatSync(fd);
    if (!st.isFile()) return { error: 'attachment-not-file', detail: a.name };
    if (st.nlink > 1) return { error: 'attachment-blocked', detail: a.name };
    if (String(st.dev) !== String(a.dev) || String(st.ino) !== String(a.ino)) return { error: 'attachment-changed', detail: a.name };
    if (st.size > BODY_FILE_MAX) return { error: 'body-file', detail: a.name };
    const buf = f.readFileSync(fd);
    if (buf.length > BODY_FILE_MAX || buf.includes(0)) return { error: 'body-file', detail: a.name };   // too big, or binary: attach it instead
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return { error: 'body-file', detail: a.name }; }   // not UTF-8: never silently replaced
    if (text.length > BODY_FILE_CHARS) return { error: 'body-file', detail: a.name };
    return { text };
  } catch { return { error: 'attachment-missing', detail: a.name }; } finally { if (fd !== undefined) try { f.closeSync(fd); } catch { /* already closed */ } }
}

module.exports = { readBodyFile, BODY_FILE_MAX, BODY_FILE_CHARS, validateAttachments, readAttachments, FILE_MAX, TOTAL_MAX, COUNT_MAX };
