// Team member avatars (pure, no Electron): the allowed mascot shapes/colors, the sanitizer used by staff.js, and the
// photo store's size/encode/prune logic. Rendering lives in src/avatars.mjs; a test keeps both id lists in sync.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MASCOT_SHAPES = ['blob', 'pebble', 'star', 'cloud', 'drop', 'bean', 'ghost', 'cube'];
const MASCOT_COLORS = ['coral', 'amber', 'lime', 'mint', 'teal', 'sky', 'indigo', 'violet', 'pink', 'slate', 'sand', 'rose'];
const HASH_RE = /^[0-9a-f]{64}$/;
const PHOTO_SIZE = 256;
const PHOTO_MAX_BYTES = 40 * 1024;
const PHOTO_INPUT_MAX = 10 * 1024 * 1024;
const QUALITY_STEPS = [90, 80, 70, 60, 50, 40, 30, 20, 12];

/** Anything → a valid avatar or null (unknown kinds, shapes, colors and malformed hashes are dropped). */
function sanitizeAvatar(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.kind === 'mascot' && MASCOT_SHAPES.includes(raw.shape) && MASCOT_COLORS.includes(raw.color)) return { kind: 'mascot', shape: raw.shape, color: raw.color };
  if (raw.kind === 'photo' && typeof raw.hash === 'string' && HASH_RE.test(raw.hash)) return { kind: 'photo', hash: raw.hash };
  return null;
}

const hashBytes = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * Re-encodes an image to a square JPEG of at most PHOTO_MAX_BYTES, lowering the quality step by step. The image is
 * an Electron nativeImage (or anything with resize/toJPEG); a re-encode carries no EXIF. → { hash, bytes } or null.
 * @param {{ resize: (o: any) => any, toJPEG: (q: number) => Buffer, isEmpty?: () => boolean }} image
 */
function encodePhoto(image, { size = PHOTO_SIZE, maxBytes = PHOTO_MAX_BYTES } = {}) {
  if (!image || image.isEmpty?.()) return null;
  const small = image.resize({ width: size, height: size, quality: 'best' });
  for (const q of QUALITY_STEPS) {
    const bytes = small.toJPEG(q);
    if (bytes && bytes.length > 0 && bytes.length <= maxBytes) return { hash: hashBytes(bytes), bytes };
  }
  return null;
}

/** The hash's file in the store (a malformed hash maps to nothing). */
const photoPath = (dir, hash) => (HASH_RE.test(String(hash)) ? path.join(dir, `${hash}.jpg`) : '');

/** Writes the photo under its content hash (idempotent). */
function storePhoto(dir, { hash, bytes }) {
  fs.mkdirSync(dir, { recursive: true });
  const p = photoPath(dir, hash);
  if (p && !fs.existsSync(p)) fs.writeFileSync(p, bytes);
  return hash;
}

const photoExists = (dir, hash) => { const p = photoPath(dir, hash); return Boolean(p) && fs.existsSync(p); };

/** The photo hashes the members reference. */
const referencedHashes = (staff) => new Set((Array.isArray(staff) ? staff : []).map((m) => (m?.avatar?.kind === 'photo' ? m.avatar.hash : '')).filter(Boolean));

/** Deletes every <hash>.jpg in the store no member references. → the number removed. */
function prunePhotos(dir, staff, opts = {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  const keep = referencedHashes(staff);
  let n = 0;
  for (const f of names) {
    const m = /^([0-9a-f]{64})\.jpg$/.exec(f);
    if (m && keep.has(m[1])) continue;
    if (m && opts.only && !opts.only.has(m[1])) continue;   // stored but not yet saved by another editor: never ours to delete
    if (!m && !f.endsWith('.jpg')) continue;   // never touch foreign files
    try { fs.unlinkSync(path.join(dir, f)); n++; } catch { /* already gone */ }
  }
  return n;
}

module.exports = { MASCOT_SHAPES, MASCOT_COLORS, PHOTO_SIZE, PHOTO_MAX_BYTES, PHOTO_INPUT_MAX, sanitizeAvatar, encodePhoto, hashBytes, photoPath, storePhoto, photoExists, referencedHashes, prunePhotos };
