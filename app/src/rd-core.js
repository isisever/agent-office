'use strict';
// v3.212 Remote desktop, pure parts (no Electron, no network): media-frame packing, input packing, coordinate
// normalisation, the session token proof, a key map for the injector and the session state machine.
const crypto = require('crypto');

const FRAME = { VIDEO_CONFIG: 0x01, VIDEO_CHUNK: 0x02, INPUT: 0x10, KF_REQUEST: 0x11, CLIP: 0x20, STATS: 0x30, END: 0x31 }   // END: host -> viewer, JSON { reason } sent right before the host closes the stream (old viewers ignore unknown frame types);
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_CLIP_BYTES = 1024 * 1024;
const MAX_CLIP_TEXT_BYTES = 256 * 1024;   // clipboard text above this is skipped (logged), never sent or applied
const IDLE_REPEAT_MS = 1000;   // capture: with no screen change, re-encode the last frame at least this often
const MAX_INPUT_PER_SEC = 1000;
const COORD_MAX = 65535;

/** Frame on the media stream: [u8 type][u32 len][payload]. */
function packFrame(type, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  if (body.length > MAX_FRAME_BYTES) throw new Error('frame too large');
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}
/** Incremental frame reader: push chunks, get whole frames; a bad length throws (the caller closes the stream). */
class FrameReader {
  constructor() { this.buf = Buffer.alloc(0); }
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out = [];
    while (this.buf.length >= 5) {
      const len = this.buf.readUInt32BE(1);
      if (len > MAX_FRAME_BYTES) throw new Error('frame too large');
      if (this.buf.length < 5 + len) break;
      out.push({ type: this.buf[0], payload: this.buf.subarray(5, 5 + len) });
      this.buf = this.buf.subarray(5 + len);
    }
    return out;
  }
}

/** Input events: move(x,y normalised 0..65535), button(down,b), wheel(dx,dy), key(down,code,mods), text(utf8). */
const INPUT = { MOVE: 1, BUTTON: 2, WHEEL: 3, KEY: 4, TEXT: 5 };
const clamp16 = (n) => Math.max(0, Math.min(COORD_MAX, Math.round(Number(n) || 0)));
function packInput(e) {
  switch (e.k) {
    case 'move': { const b = Buffer.alloc(5); b[0] = INPUT.MOVE; b.writeUInt16BE(clamp16(e.x), 1); b.writeUInt16BE(clamp16(e.y), 3); return b; }
    case 'button': return Buffer.from([INPUT.BUTTON, e.down ? 1 : 0, Math.max(0, Math.min(4, e.b | 0))]);
    case 'wheel': { const b = Buffer.alloc(5); b[0] = INPUT.WHEEL; b.writeInt16BE(Math.max(-32768, Math.min(32767, e.dx | 0)), 1); b.writeInt16BE(Math.max(-32768, Math.min(32767, e.dy | 0)), 3); return b; }
    case 'key': { const code = Buffer.from(String(e.code || '').slice(0, 32)); return Buffer.concat([Buffer.from([INPUT.KEY, e.down ? 1 : 0, e.mods & 0x0f, code.length]), code]); }
    case 'text': { const t = Buffer.from(String(e.text || '')); const cut = t.subarray(0, 256); return Buffer.concat([Buffer.from([INPUT.TEXT]), cut]); }
    default: throw new Error('unknown input');
  }
}
/** → event or null (malformed input is dropped, never thrown at the host). */
function unpackInput(b) {
  if (!Buffer.isBuffer(b) || b.length < 1) return null;
  switch (b[0]) {
    case INPUT.MOVE: return b.length === 5 ? { k: 'move', x: b.readUInt16BE(1), y: b.readUInt16BE(3) } : null;
    case INPUT.BUTTON: return b.length === 3 && b[2] <= 4 ? { k: 'button', down: b[1] === 1, b: b[2] } : null;
    case INPUT.WHEEL: return b.length === 5 ? { k: 'wheel', dx: b.readInt16BE(1), dy: b.readInt16BE(3) } : null;
    case INPUT.KEY: return b.length >= 4 && b.length === 4 + b[3] ? { k: 'key', down: b[1] === 1, mods: b[2], code: b.subarray(4).toString() } : null;
    case INPUT.TEXT: return b.length > 1 && b.length <= 257 ? { k: 'text', text: b.subarray(1).toString() } : null;
    default: return null;
  }
}
/** Pointer position in the viewer canvas → 0..65535 on the remote display; ignores a degenerate canvas. */
function normalizePoint(px, py, w, h) {
  if (!(w > 0) || !(h > 0)) return { x: 0, y: 0 };
  return { x: clamp16((Math.min(Math.max(px, 0), w) / w) * COORD_MAX), y: clamp16((Math.min(Math.max(py, 0), h) / h) * COORD_MAX) };
}
/** 0..65535 → physical pixels of a display (origin + size in pixels). */
const denormalizePoint = (x, y, d) => ({ x: Math.round(d.x + (x / COORD_MAX) * (d.w - 1)), y: Math.round(d.y + (y / COORD_MAX) * (d.h - 1)) });

/** 1000 input events per second, then the rest of that second is dropped. */
class InputLimiter {
  constructor(now = Date.now, max = MAX_INPUT_PER_SEC) { this.now = now; this.max = max; this.start = 0; this.n = 0; }
  take() { const t = this.now(); if (t - this.start >= 1000) { this.start = t; this.n = 0; } return ++this.n <= this.max; }
}

/** The proof the controller sends first on the media stream: HMAC(token, "rd/v1" || controllerPub || serverPub). */
function tokenProof(tokenHex, controllerPubHex, serverPubHex) {
  return crypto.createHmac('sha256', Buffer.from(tokenHex, 'hex')).update(Buffer.concat([Buffer.from('rd/v1'), Buffer.from(controllerPubHex, 'hex'), Buffer.from(serverPubHex, 'hex')])).digest();
}
function checkProof(tokenHex, controllerPubHex, serverPubHex, proof) {
  const want = tokenProof(tokenHex, controllerPubHex, serverPubHex);
  return Buffer.isBuffer(proof) && proof.length === want.length && crypto.timingSafeEqual(proof, want);
}

/** Minimal KeyboardEvent.code → macOS kVK table for the injector (letters, digits and common keys; the rest uses `text`). */
const MAC_VK = { KeyA: 0, KeyS: 1, KeyD: 2, KeyF: 3, KeyH: 4, KeyG: 5, KeyZ: 6, KeyX: 7, KeyC: 8, KeyV: 9, KeyB: 11, KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyY: 16, KeyT: 17,
  Digit1: 18, Digit2: 19, Digit3: 20, Digit4: 21, Digit6: 22, Digit5: 23, Digit9: 25, Digit7: 26, Digit8: 28, Digit0: 29, KeyO: 31, KeyU: 32, KeyI: 34, KeyP: 35, Enter: 36, KeyL: 37, KeyJ: 38,
  KeyK: 40, KeyN: 45, KeyM: 46, Tab: 48, Space: 49, Backspace: 51, Escape: 53, MetaLeft: 55, ShiftLeft: 56, AltLeft: 58, ControlLeft: 59, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126 };
const WIN_VK = { Backspace: 0x08, Tab: 0x09, Enter: 0x0d, ShiftLeft: 0x10, ControlLeft: 0x11, AltLeft: 0x12, Escape: 0x1b, Space: 0x20, ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, MetaLeft: 0x5b };
for (let i = 0; i < 26; i++) WIN_VK[`Key${String.fromCharCode(65 + i)}`] = 0x41 + i;
for (let i = 0; i < 10; i++) WIN_VK[`Digit${i}`] = 0x30 + i;
const keyCodeFor = (platform, code) => (platform === 'darwin' ? MAC_VK[code] : WIN_VK[code]) ?? null;

/** Session state machine (both sides): idle → pending → live → ended. Any other move is refused. */
const NEXT = { idle: ['pending'], pending: ['live', 'ended'], live: ['ended'], ended: [] };
class RdSession {
  constructor(id, role) { this.id = id; this.role = role; this.state = 'idle'; this.reason = null; }
  to(next, reason) { if (!NEXT[this.state].includes(next)) return false; this.state = next; if (reason) this.reason = reason; return true; }
}
/**
 * Host-side send governor. When the transport cannot keep up (socket write queue above maxQueued bytes) video is dropped
 * instead of buffered: a queue of seconds of video is seconds of latency. Deltas are skipped until the next keyframe,
 * because a delta after a dropped one cannot be decoded. Keyframes always go out. decide() returns
 * { send, wantKey }: wantKey asks the caller to have the encoder produce a keyframe (the caller rate-limits it).
 */
function createSendGovernor(maxQueued = 512 * 1024) {
  let waitKey = false; const stats = { dropped: 0, queuedMax: 0 };
  return {
    decide(isKey, queued) {
      if (queued > stats.queuedMax) stats.queuedMax = queued;
      if (isKey) { waitKey = false; return { send: true, wantKey: false }; }
      if (waitKey || queued > maxQueued) { stats.dropped++; waitKey = true; return { send: false, wantKey: queued <= maxQueued }; }
      return { send: true, wantKey: false };
    },
    isWaiting() { return waitKey; },
    /** A send failed: the viewer lost a chunk, so wait for the next keyframe. */
    markBroken() { waitKey = true; },
    /** Counters since the last call (then reset). */
    takeStats() { const s = { ...stats }; stats.dropped = 0; stats.queuedMax = 0; return s; },
  };
}
module.exports = { createSendGovernor, FRAME, INPUT, MAX_FRAME_BYTES, MAX_CLIP_BYTES, MAX_CLIP_TEXT_BYTES, IDLE_REPEAT_MS, MAX_INPUT_PER_SEC, COORD_MAX, packFrame, FrameReader, packInput, unpackInput, normalizePoint, denormalizePoint, InputLimiter, tokenProof, checkProof, keyCodeFor, RdSession };
