// Files referenced by a dispatched task: they travel with it over the encrypted link (cap 'task-files').
// Sender: every local file the task text names by an absolute (or ~/) path is read and sent; what cannot be sent is listed.
// Receiver: saved under <project>/.agent-office/inbox/<task id>/ and the paths in the text are rewritten.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_FILES = 20;
const MAX_FILE = 10 * 1024 * 1024;
const MAX_TOTAL = 25 * 1024 * 1024;
const SECRET_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', 'Keychains']);
const SECRET_NAMES = new Set(['.credentials.json', 'credentials.json', '.claude.json', 'auth.json', 'keys.bin', 'own.bin', 'devices.json', '.netrc']);
const START = '(?:~[\\\\/]|\\/|[A-Za-z]:[\\\\/])';

const expand = (ref, home) => (/^~[\\/]/.test(ref) ? path.join(home, ref.slice(2)) : ref);
const statOf = (p) => { try { return fs.statSync(p); } catch { return null; } };
const trim = (s) => s.replace(/(:\d+(:\d+)?)?[.,:;!]*$/, '');

/** The path-like strings of a task text, as written there. A bare path with spaces is extended while a file exists. */
function findRefs(text, home = os.homedir()) {
  const refs = new Set();
  const rest = String(text).replace(new RegExp(`([\`"'])(${START}[^\`"'\\n]+)\\1`, 'g'), (_m, _q, ref) => { refs.add(ref); return ' '; });
  const bare = new RegExp(`(?<![\\w.:\\/\\\\~-])${START}[^\\s\`"'<>()\\[\\]{}|*?,;]+`, 'g');
  for (let m; (m = bare.exec(rest));) {
    let ref = trim(m[0]);
    if (!statOf(expand(ref, home))?.isFile()) {
      const line = rest.slice(m.index, m.index + 400).split('\n')[0];
      for (const w of line.matchAll(/\S(?=\s|$)/g)) {
        const longer = trim(line.slice(0, w.index + 1));
        if (longer.length > ref.length && statOf(expand(longer, home))?.isFile()) ref = longer;
      }
    }
    if (ref.length > 1) refs.add(ref);
  }
  return [...refs];
}

/** → { files: [{ ref, name, data }], notSent: [{ ref, reason }] } */
function collect(text, home = os.homedir()) {
  const files = [];
  const notSent = [];
  let total = 0;
  for (const ref of findRefs(text, home)) {
    const full = expand(ref, home);
    const st = statOf(full);
    const no = (reason) => notSent.push({ ref, reason });
    if (!st) {
      if (full.startsWith(home + path.sep) && path.extname(full)) no('not found');
      continue;
    }
    if (!st.isFile()) { if (full.startsWith(home + path.sep)) no('folder'); continue; }
    let real;
    try { real = fs.realpathSync(full); } catch { no('unreadable'); continue; }
    if (real.split(path.sep).some((s) => SECRET_DIRS.has(s)) || SECRET_NAMES.has(path.basename(real))) { no('credential file'); continue; }
    if (ref.length > 1024) { no('path too long'); continue; }
    if (st.size > MAX_FILE || total + st.size > MAX_TOTAL) { no('too large'); continue; }
    if (files.length >= MAX_FILES) { no('too many files'); continue; }
    try { files.push({ ref, name: path.basename(full).slice(0, 120), data: fs.readFileSync(real) }); total += st.size; } catch { no('unreadable'); }
  }
  return { files, notSent };
}

/** The cmd-file frames of one file. */
function* frames(id, n, file, chunk) {
  const sha = crypto.createHash('sha256').update(file.data).digest('hex');
  for (let at = 0; ; at += chunk) {
    const last = at + chunk >= file.data.length;
    yield { t: 'cmd-file', id, n, name: file.name, ref: file.ref, data: file.data.subarray(at, at + chunk).toString('base64'), ...(last ? { last: true, sha } : {}) };
    if (last) return;
  }
}

/** The receiving buffer: one task at a time per device, held in memory until its cmd arrives. */
class Incoming {
  constructor() { this.byPub = new Map(); }
  add(pub, m) {
    let t = this.byPub.get(pub);
    if (!t || t.id !== m.id) this.byPub.set(pub, t = { id: m.id, total: 0, parts: new Map() });
    let f = t.parts.get(m.n);
    if (!f) t.parts.set(m.n, f = { name: m.name, ref: m.ref, chunks: [], done: false, bad: false });
    const buf = Buffer.from(m.data, 'base64');
    if (f.done || f.bad || t.parts.size > MAX_FILES || t.total + buf.length > MAX_TOTAL) { f.bad = true; return; }
    t.total += buf.length;
    f.chunks.push(buf);
    if (m.last) {
      f.data = Buffer.concat(f.chunks);
      f.chunks = [];
      f.done = true;
      f.bad = crypto.createHash('sha256').update(f.data).digest('hex') !== m.sha;
    }
  }
  /** → the files of that task ([{ ref, name, data | null }]), and the buffer is dropped. */
  take(pub, id) {
    const t = this.byPub.get(pub);
    this.byPub.delete(pub);
    return t && t.id === id ? [...t.parts.values()].map((f) => ({ ref: f.ref, name: f.name, data: f.done && !f.bad ? f.data : null })) : [];
  }
}

const safeName = (name) => String(name).split(/[\\/]/).pop().replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/^\.+/, '_') || 'file';

/** Saves the received files into the project's inbox → { text (paths rewritten), failed: [name] }. */
function deliver(text, files, projectDir, id) {
  const failed = [];
  const saved = [];
  let dir = '';
  try {
    const root = fs.realpathSync(projectDir);
    const inbox = path.join(root, '.agent-office', 'inbox');
    fs.mkdirSync(inbox, { recursive: true });
    // the repository may carry a symlink there: never write outside the project
    if (!fs.realpathSync(inbox).startsWith(root + path.sep)) throw new Error('outside');
    try { fs.writeFileSync(path.join(inbox, '.gitignore'), '*\n', { flag: 'wx' }); } catch { /* there already */ }
    dir = path.join(inbox, safeName(id));
    fs.mkdirSync(dir, { recursive: true });
  } catch { dir = ''; }
  files.forEach((f, i) => {
    try {
      if (!dir || !f.data) throw new Error('incomplete');
      let dest = path.join(dir, safeName(f.name));
      if (saved.some((s) => s.dest === dest)) dest = path.join(dir, `${i}-${safeName(f.name)}`);
      fs.writeFileSync(dest, f.data, { flag: 'wx', mode: 0o600 });
      saved.push({ ref: f.ref, dest });
    } catch { failed.push(safeName(f.name)); }
  });
  let out = String(text);
  for (const s of saved.sort((a, b) => b.ref.length - a.ref.length)) out = out.split(s.ref).join(s.dest);
  if (failed.length) out += `\n\n[Agent Office: these files did not arrive: ${failed.join(', ')}]`;
  return { text: out, failed };
}

/** The note about files that stayed behind, appended to the task while it still fits maxBytes. */
function withNote(text, notSent, maxBytes) {
  if (!notSent.length) return text;
  const full = `${text}\n\n[Agent Office: not transferred from the sending machine: ${notSent.map((x) => `${x.ref} (${x.reason})`).join(', ')}]`;
  const short = `${text}\n\n[Agent Office: ${notSent.length} referenced file(s) were not transferred]`;
  return [full, short].find((s) => Buffer.byteLength(s, 'utf8') <= maxBytes) || text;
}

module.exports = { MAX_FILES, MAX_FILE, MAX_TOTAL, findRefs, collect, frames, Incoming, deliver, withNote };
