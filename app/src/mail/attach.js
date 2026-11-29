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
    dirs: [path.join(home, '.ssh'), path.join(lib, 'Keychains'), ...(userData ? [userData] : []), path.join(lib, 'Application Support', 'Agent Office')],
    homePrefixes: [path.join(home, '.claude')],
  };
}

const inside = (child, dir) => child === dir || child.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/**
 * @param {unknown} list absolute paths
 * @param {{ home?: string, userData?: string, fsImpl?: typeof fs }} [opt]
 * @returns {{ attachments: { path: string, name: string, size: number }[] } | { error: string, detail?: string }}
 */
function validateAttachments(list, opt = {}) {
  if (list == null) return { attachments: [] };
  if (!Array.isArray(list)) return { error: 'attachment' };
  if (list.length > COUNT_MAX) return { error: 'attachment-count' };
  const f = opt.fsImpl || fs;
  const home = f.realpathSync(opt.home || os.homedir());
  const block = blockedRoots(home, opt.userData);
  const seen = new Set();
  const out = [];
  let total = 0;
  for (const raw of list) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw) || raw.includes('\0')) return { error: 'attachment-path' };
    let real;
    try { real = f.realpathSync(raw); } catch { return { error: 'attachment-missing', detail: path.basename(raw) }; }
    if (block.dirs.some((d) => inside(real, d)) || block.homePrefixes.some((p) => real.startsWith(p))) return { error: 'attachment-blocked', detail: path.basename(real) };
    let st;
    try { st = f.statSync(real); } catch { return { error: 'attachment-missing', detail: path.basename(real) }; }
    if (!st.isFile()) return { error: 'attachment-not-file', detail: path.basename(real) };
    if (st.size > FILE_MAX) return { error: 'attachment-too-large', detail: path.basename(real) };
    if (seen.has(real)) continue;
    seen.add(real);
    total += st.size;
    if (total > TOTAL_MAX) return { error: 'attachment-total' };
    out.push({ path: real, name: path.basename(real).replace(/[\r\n"\\]/g, '_'), size: st.size });
  }
  return { attachments: out };
}

/** Reads the stored attachments for sending: validated again, then the bytes. → { files: { name, size, data }[] } | { error } */
function readAttachments(stored, opt = {}) {
  const v = validateAttachments((stored || []).map((a) => a.path), opt);
  if (v.error) return v;
  const f = opt.fsImpl || fs;
  return { files: v.attachments.map((a) => ({ name: a.name, size: a.size, data: f.readFileSync(a.path) })) };
}

module.exports = { validateAttachments, readAttachments, FILE_MAX, TOTAL_MAX, COUNT_MAX };
