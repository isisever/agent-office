'use strict';
// Files a phone attaches to a ctl-send: checked, then written to a private temp folder of the app and referenced
// in the message as @paths (the same way a pasted image reaches a terminal tab). The wire frame is 64 KB, so the
// total is small on purpose; the phone shrinks photos to fit and shows the refusal reason otherwise.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ATTACH_MAX_COUNT = 3;
const ATTACH_MAX_B64 = 44 * 1024;      // all files together, base64 characters (a ctl-send line must stay under MAX_FRAME)
const ATTACH_KEEP_MS = 7 * 864e5;

/** A file name safe to put in a path and a prompt: no folders, no control characters or spaces, a short stem. */
function safeName(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[^\w.-]+/g, '_').replace(/^\.+/, '');
  const ext = path.extname(base).slice(0, 8);
  const stem = base.slice(0, base.length - path.extname(base).length).slice(0, 40) || 'file';
  return stem + ext;
}

/** [{ name, data (base64) }] → the same, validated, or null when it is not a usable list. */
function cleanAttachments(list) {
  if (!Array.isArray(list) || list.length === 0 || list.length > ATTACH_MAX_COUNT) return null;
  let total = 0;
  const out = [];
  for (const it of list) {
    if (!it || typeof it.name !== 'string' || typeof it.data !== 'string' || !it.data || !/^[A-Za-z0-9+/]+={0,2}$/.test(it.data)) return null;
    total += it.data.length;
    if (total > ATTACH_MAX_B64) return null;
    out.push({ name: safeName(it.name), data: it.data });
  }
  return out;
}

/** Writes the files (0600, folder 0700, a random prefix so nothing is overwritten); files older than 7 days go. → paths | null */
function saveAttachments(dir, list) {
  const files = cleanAttachments(list);
  if (!files) return null;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(dir)) { try { const p = path.join(dir, f); if (Date.now() - fs.statSync(p).mtimeMs > ATTACH_KEEP_MS) fs.rmSync(p); } catch { /* gone */ } }
    return files.map((f) => {
      const p = path.join(dir, `${crypto.randomBytes(4).toString('hex')}-${f.name}`);
      fs.writeFileSync(p, Buffer.from(f.data, 'base64'), { mode: 0o600, flag: 'wx' });
      return p;
    });
  } catch (e) { console.error('phone attachments:', e.message); return null; }
}

module.exports = { ATTACH_MAX_COUNT, ATTACH_MAX_B64, safeName, cleanAttachments, saveAttachments };
