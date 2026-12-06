'use strict';
// Host-side input injector. Maps decoded rd input events (see rd-core unpackInput) onto the native addon
// (CGEvent on macOS, SendInput on Windows). The native module is injectable so the mapping is unit-testable.
const { InputLimiter, COORD_MAX } = require('./rd-core');
const { createFrameTracker, findFrameHit } = require('./rd-own-frame');

const FAIL_LOG_MS = 5000;   // at most one input-failed line per this long
const MOD = { SHIFT: 1, CTRL: 2, ALT: 4, META: 8 };

// KeyboardEvent.code -> macOS kVK (ANSI/ISO). Text that has no code is typed through `text` events instead.
const MAC = {
  KeyA: 0, KeyS: 1, KeyD: 2, KeyF: 3, KeyH: 4, KeyG: 5, KeyZ: 6, KeyX: 7, KeyC: 8, KeyV: 9, IntlBackslash: 10, KeyB: 11, KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyY: 16, KeyT: 17,
  Digit1: 18, Digit2: 19, Digit3: 20, Digit4: 21, Digit6: 22, Digit5: 23, Equal: 24, Digit9: 25, Digit7: 26, Minus: 27, Digit8: 28, Digit0: 29, BracketRight: 30, KeyO: 31, KeyU: 32,
  BracketLeft: 33, KeyI: 34, KeyP: 35, Enter: 36, KeyL: 37, KeyJ: 38, Quote: 39, KeyK: 40, Semicolon: 41, Backslash: 42, Comma: 43, Slash: 44, KeyN: 45, KeyM: 46, Period: 47, Tab: 48,
  Space: 49, Backquote: 50, Backspace: 51, Escape: 53, MetaRight: 54, MetaLeft: 55, ShiftLeft: 56, CapsLock: 57, AltLeft: 58, ControlLeft: 59, ShiftRight: 60, AltRight: 61, ControlRight: 62,
  F5: 96, F6: 97, F7: 98, F3: 99, F8: 100, F9: 101, F11: 103, F10: 109, F12: 111, Home: 115, PageUp: 116, Delete: 117, F4: 118, End: 119, F2: 120, PageDown: 121, F1: 122,
  ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126, NumpadDecimal: 65, NumpadMultiply: 67, NumpadAdd: 69, NumpadDivide: 75, NumpadEnter: 76, NumpadSubtract: 78,
  Numpad0: 82, Numpad1: 83, Numpad2: 84, Numpad3: 85, Numpad4: 86, Numpad5: 87, Numpad6: 88, Numpad7: 89, Numpad8: 91, Numpad9: 92,
};

// KeyboardEvent.code -> Windows virtual-key; `ext` marks keys that need KEYEVENTF_EXTENDEDKEY.
const WIN = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, ShiftLeft: 0xa0, ShiftRight: 0xa1, ControlLeft: 0xa2, ControlRight: 0xa3, AltLeft: 0xa4, AltRight: 0xa5, Pause: 0x13, CapsLock: 0x14,
  Escape: 0x1b, Space: 0x20, PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24, ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, PrintScreen: 0x2c, Insert: 0x2d,
  Delete: 0x2e, MetaLeft: 0x5b, MetaRight: 0x5c, ContextMenu: 0x5d, NumpadMultiply: 0x6a, NumpadAdd: 0x6b, NumpadSubtract: 0x6d, NumpadDecimal: 0x6e, NumpadDivide: 0x6f, NumLock: 0x90,
  ScrollLock: 0x91, Semicolon: 0xba, Equal: 0xbb, Comma: 0xbc, Minus: 0xbd, Period: 0xbe, Slash: 0xbf, Backquote: 0xc0, BracketLeft: 0xdb, Backslash: 0xdc, BracketRight: 0xdd, Quote: 0xde,
  IntlBackslash: 0xe2, NumpadEnter: 0x0d,
};
for (let i = 0; i < 26; i++) WIN[`Key${String.fromCharCode(65 + i)}`] = 0x41 + i;
for (let i = 0; i < 10; i++) { WIN[`Digit${i}`] = 0x30 + i; WIN[`Numpad${i}`] = 0x60 + i; }
for (let i = 1; i <= 12; i++) WIN[`F${i}`] = 0x6f + i;
const WIN_EXT = new Set(['ControlRight', 'AltRight', 'MetaLeft', 'MetaRight', 'ContextMenu', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown',
  'NumpadEnter', 'NumpadDivide', 'NumLock', 'PrintScreen']);
const MODIFIER_BIT = { ShiftLeft: MOD.SHIFT, ShiftRight: MOD.SHIFT, ControlLeft: MOD.CTRL, ControlRight: MOD.CTRL, AltLeft: MOD.ALT, AltRight: MOD.ALT, MetaLeft: MOD.META, MetaRight: MOD.META };

/** -> { vk, ext } for the platform, or null for unknown codes. */
function mapKey(platform, code) {
  if (platform === 'darwin') return code in MAC ? { vk: MAC[code], ext: false } : null;
  if (platform === 'win32') return code in WIN ? { vk: WIN[code], ext: WIN_EXT.has(code) } : null;
  return null;
}

/** 0..65535 on the captured display -> global pixels. `display` = { x, y, w, h } in the OS's global coordinate space. */
function toGlobal(nx, ny, display) {
  const fx = Math.min(Math.max(nx, 0), COORD_MAX) / COORD_MAX, fy = Math.min(Math.max(ny, 0), COORD_MAX) / COORD_MAX;
  return { x: display.x + fx * (display.w - 1), y: display.y + fy * (display.h - 1) };
}

/**
 * opts: native (addon), platform, getDisplay() -> {x,y,w,h} of the captured display (global coords), limiter.
 * Windows only: ownFrame = { frames() -> [{id,bounds,content,scale}] in screen px, act(id, 'minimize'|'maximize'|'close') } holds back
 * a left-down on our own window frame (see rd-own-frame.js); log(event, fields) writes proof lines (rd-debug.log).
 * handle(event) never throws; returns true when the event was injected.
 */
function createInjector(opts) {
  const native = opts.native, platform = opts.platform || process.platform, limiter = opts.limiter || new InputLimiter();
  let pos = { x: 0, y: 0 }, held = new Set(), heldKeys = new Map(), mods = 0, clicks = { t: 0, b: -1, n: 0, x: 0, y: 0 };
  const ownFrame = platform === 'win32' ? opts.ownFrame : null, tracker = createFrameTracker();
  const dbg = (event, fields) => { try { opts.log?.(event, fields); } catch { /* best effort */ } };
  const dragButton = () => (held.has(0) ? 0 : held.has(2) ? 2 : held.has(1) ? 1 : -1);
  const setMods = (m) => { if (m !== mods) { mods = m; if (native.setFlags) native.setFlags(m); } };

  function ownFrameAtPointer() {
    try { return !!findFrameHit(pos.x, pos.y, ownFrame.frames() || []); } catch { return false; }
  }

  // Left button on Windows with own-frame protection. Returns null to fall through to the normal injection.
  function handleOwnFrame(e) {
    let frames = [];
    try { frames = ownFrame.frames() || []; } catch { /* no frames: behave as before */ }
    if (e.down) {
      const d = tracker.down(pos.x, pos.y, frames);
      if (d.hold) { dbg('input-button', { b: 0, down: true, ownFrame: true, action: 'hold' }); return true; }
      dbg('input-button', { b: 0, down: true, ownFrame: false, action: 'inject' });
      return null;
    }
    const u = tracker.up(pos.x, pos.y, frames);
    if (u.release) { dbg('input-button', { b: 0, down: false, ownFrame: false, action: 'inject' }); return null; }
    dbg('input-button', { b: 0, down: false, ownFrame: true, action: u.action });
    if (u.action === 'click') {
      // down and up back to back: any modal loop the down starts is ended by the up straight away
      native.button(0, true, pos.x, pos.y, 1);
      native.button(0, false, pos.x, pos.y, 1);
    } else ownFrame.act(u.id, u.action);
    return true;
  }

  // Windows: a failed SendInput (the addon returns 0 on success, a Win32 error otherwise; older builds return undefined) and,
  // on every button-down, an elevated foreground window (UIPI drops our input there with no error at all). Both are logged,
  // at most one line per FAIL_LOG_MS.
  let lastFail = 0;
  const elevatedForeground = () => { try { return !!(native.foregroundElevated && native.foregroundElevated()); } catch { return false; } };
  function noteResult(r, what, isButtonDown) {
    const failed = typeof r === 'number' && r !== 0;
    if (!failed && !isButtonDown) return;
    const now = Date.now();
    if (now - lastFail < FAIL_LOG_MS) return;   // throttle first: no token probe per event during a failure burst
    const elevated = elevatedForeground();
    if (!failed && !elevated) return;
    lastFail = now;
    if (failed) dbg('input-failed', { what, err: r, elevatedForeground: elevated });
    else dbg('input-maybe-blocked', { what, elevatedForeground: true });
  }

  function handle(e) {
    if (!native || !e || !limiter.take()) return false;
    const display = opts.getDisplay();
    if (!display || !(display.w > 0) || !(display.h > 0)) return false;
    try {
      switch (e.k) {
        case 'move': pos = toGlobal(e.x, e.y, display); noteResult(native.move(pos.x, pos.y, dragButton()), 'move'); return true;
        case 'button': {
          if (!(e.b >= 0 && e.b <= 4)) return false;
          if (ownFrame && e.b === 0) {
            const r = handleOwnFrame(e);
            if (r !== null) return r;
          } else if (ownFrame && ownFrameAtPointer()) {
            // right/middle on our own frame: a right-click on the caption opens the system menu (a modal loop), so drop it
            dbg('input-button', { b: e.b, down: !!e.down, ownFrame: true, action: 'drop' });
            return true;
          } else dbg('input-button', { b: e.b, down: !!e.down, ownFrame: false, action: 'inject' });
          if (e.down) {
            const now = Date.now();
            const near = Math.abs(pos.x - clicks.x) < 5 && Math.abs(pos.y - clicks.y) < 5;
            clicks = { t: now, b: e.b, n: clicks.b === e.b && near && now - clicks.t < 500 ? clicks.n + 1 : 1, x: pos.x, y: pos.y };
            held.add(e.b);
          } else held.delete(e.b);
          noteResult(native.button(e.b, !!e.down, pos.x, pos.y, clicks.n), 'button', !!e.down);
          return true;
        }
        case 'wheel': noteResult(native.wheel(Math.sign(e.dx) * Math.min(Math.ceil(Math.abs(e.dx) / 40), 20), -Math.sign(e.dy) * Math.min(Math.ceil(Math.abs(e.dy) / 40), 20)), 'wheel'); return true;
        case 'key': {
          const k = mapKey(platform, e.code);
          if (!k) return false;
          const bit = MODIFIER_BIT[e.code];
          // macOS needs the modifier flags set on the key events themselves; Windows sends modifiers as real key events.
          setMods(bit ? (e.down ? mods | bit : mods & ~bit) : (e.mods & 0x0f) | 0);
          if (e.down) heldKeys.set(e.code, k); else heldKeys.delete(e.code);
          noteResult(native.key(k.vk, !!e.down, k.ext), 'key');
          return true;
        }
        case 'text': noteResult(native.text(String(e.text)), 'text'); return true;
        default: return false;
      }
    } catch { return false; }
  }
  /** Release everything the controller still holds (call on session end so no key/button stays stuck). */
  function releaseAll() {
    for (const b of held) try { native.button(b, false, pos.x, pos.y, 1); } catch { /* ignore */ }
    held = new Set(); tracker.cancel();
    for (const k of heldKeys.values()) try { native.key(k.vk, false, k.ext); } catch { /* ignore */ }   // key-ups: setFlags(0) does nothing on Windows
    heldKeys = new Map();
    if (native && native.setFlags) { try { native.setFlags(0); } catch { /* ignore */ } }
    mods = 0;
  }
  return { handle, releaseAll };
}

/** Accessibility trust (macOS). Other platforms always report true. prompt=true shows the system prompt. */
function accessibilityTrusted(native, prompt = false, platform = process.platform) {
  if (platform !== 'darwin') return true;
  if (!native || !native.trusted) return false;
  try { return !!native.trusted(!!prompt); } catch { return false; }
}

module.exports = { MOD, MAC, WIN, mapKey, toGlobal, createInjector, accessibilityTrusted };
