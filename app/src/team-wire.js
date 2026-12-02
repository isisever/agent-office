// Office Team on the phone wire (cap 'team'): pure helpers, no Electron. The desktop only talks `team` to a phone that
// announced the cap, and only while team mode is on (see Link.helloCaps / Link.teamIdOk).
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const AV = require('./avatar-core.js');
const TC = require('./team-chat.js');

const TEAM_CAP = 'team';
const MAX_TEAM_MEMBERS = 50;
const MAX_TEXT = 140;
const MAX_NAME = 80;
const MAX_ROLE = 60;
const HASH_RE = /^[0-9a-f]{64}$/;

/** `team:<staffId>` with a well-formed staff id → the staff id, else ''. */
const WIRE_STAFF_RE = /^s-[0-9a-f]{6,16}$/;   // what Staff.newStaffId makes; stricter than team-chat's file-name-safe check
const memberOfProjectId = (id) => { const s = TC.staffIdOf(typeof id === 'string' ? id : ''); return WIRE_STAFF_RE.test(s) ? s : ''; };

/** A stable mascot for a member without a chosen avatar (old data, old phones): picked from the id's hash. */
function defaultAvatar(staffId) {
  const h = crypto.createHash('sha256').update(String(staffId)).digest();
  return { kind: 'mascot', shape: AV.MASCOT_SHAPES[h[0] % AV.MASCOT_SHAPES.length], color: AV.MASCOT_COLORS[h[1] % AV.MASCOT_COLORS.length] };
}

/** One wire row from a `team:chats` row ({ id, name, role (string), avatar, preview, mine, at, running }). */
function cleanMember(r) {
  if (!r || typeof r !== 'object' || !memberOfProjectId(`team:${r.id}`) || typeof r.name !== 'string') return null;
  const text = typeof r.preview === 'string' ? r.preview.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
  return {
    id: r.id, name: r.name.slice(0, MAX_NAME), role: typeof r.role === 'string' ? r.role.slice(0, MAX_ROLE) : '',
    avatar: AV.sanitizeAvatar(r.avatar) || defaultAvatar(r.id),
    lastPreview: { text, mine: r.mine === true },
    at: Number.isFinite(r.at) && r.at >= 0 ? Math.floor(r.at) : 0,
    running: r.running === true,
  };
}
const cleanMembers = (rows) => (Array.isArray(rows) ? rows : []).map(cleanMember).filter(Boolean).slice(0, MAX_TEAM_MEMBERS);

/**
 * The photo bytes for a hash as base64, or null: the hash must be exactly 64 lowercase hex, the file must be a JPEG of at
 * most PHOTO_MAX_BYTES, so the reply line always fits MAX_FRAME.
 */
function avatarPayload(dir, hash) {
  if (typeof hash !== 'string' || !HASH_RE.test(hash)) return null;
  try {
    const p = AV.photoPath(dir, hash);
    if (!p) return null;
    const buf = fs.readFileSync(p);
    if (buf.length === 0 || buf.length > AV.PHOTO_MAX_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    return buf.toString('base64');
  } catch { return null; }
}

/**
 * Fits a ctl-team reply into one wire frame: when the rows are too big (multi-byte names and previews, up to 50
 * members), the long fields are trimmed first, then members past the limit are dropped. `truncated` tells the phone.
 */
const REPLY_BUDGET = 60 * 1024;   // under the 64 KB frame, leaving room for the envelope
const sizeOf = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
function fitMembers(rows, budget = REPLY_BUDGET) {
  let list = rows;
  if (sizeOf(list) <= budget) return { members: list, truncated: false };
  list = list.map((m) => ({ ...m, name: [...m.name].slice(0, 40).join(''), role: [...m.role].slice(0, 30).join(''), lastPreview: { ...m.lastPreview, text: [...m.lastPreview.text].slice(0, 40).join('') } }));
  let truncated = false;
  while (list.length > 0 && sizeOf(list) > budget) { list = list.slice(0, -1); truncated = true; }
  return { members: list, truncated };
}

module.exports = { fitMembers, REPLY_BUDGET, TEAM_CAP, MAX_TEAM_MEMBERS, HASH_RE, memberOfProjectId, defaultAvatar, cleanMember, cleanMembers, avatarPayload };
