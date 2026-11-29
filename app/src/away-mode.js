// Away mode (main process): cover every display with a black full-screen window and block local interaction while
// sessions, routines and UI automation keep running. This is NOT a macOS lock (a real lock breaks click automation
// such as FortiClient), and it is not a security boundary: power-off or a forced restart still gets past it.
// Electron is injected so the module is testable with mocks. Nothing here is persisted except the salted PIN hash.
'use strict';
const nodeCrypto = require('crypto');
const path = require('path');

const PIN_MIN = 4;
const PIN_MAX = 64;
const MAX_FAILS = 5;          // wrong PINs before a pause
const PAUSE_MS = 30_000;

/** @param {unknown} pin */
const validPin = (pin) => typeof pin === 'string' && pin.length >= PIN_MIN && pin.length <= PIN_MAX;

/** A salted scrypt record for a PIN: 'scrypt$<salt hex>$<hash hex>'. Never the PIN itself. */
function hashPin(pin, crypto = nodeCrypto) {
  if (!validPin(pin)) throw new Error('invalid pin');
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pin, salt, 32).toString('hex')}`;
}

/** @param {unknown} pin @param {unknown} record */
function verifyPin(pin, record, crypto = nodeCrypto) {
  if (!validPin(pin) || typeof record !== 'string') return false;
  const [kind, saltHex, hashHex] = record.split('$');
  const pw = /** @type {string} */ (pin);
  if (kind !== 'scrypt' || !/^[0-9a-f]{32}$/.test(saltHex || '') || !/^[0-9a-f]{64}$/.test(hashHex || '')) return false;
  const got = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(got, Buffer.from(hashHex, 'hex'));
}

const PAGE = path.join(__dirname, 'away.html');
const PRELOAD = path.join(__dirname, 'away-preload.js');

/**
 * @param {{ BrowserWindow: any, screen: any, systemPreferences?: any, app: any, ipcMain?: any, platform?: string, now?: () => number }} electron
 * @param {{ getPinRecord?: () => string | null, onChange?: (on: boolean) => void, lockNow?: (why: string) => any, startWatchdog?: () => any, onFailSafe?: (why: string) => void }} [opts]
 */
/** Lockout length after the n-th run of MAX_FAILS wrong PINs: 30 s, 60 s, 120 s ... capped at 1 h. */
function pauseFor(n) { return Math.min(PAUSE_MS * 2 ** n, 3_600_000); }

function createAway(electron, opts = {}) {
  const { BrowserWindow, screen, systemPreferences, app, ipcMain } = electron;
  const platform = electron.platform || process.platform;
  const now = electron.now || Date.now;
  const getPinRecord = opts.getPinRecord || (() => null);
  /** @type {Map<number, any>} display id → cover window */
  const covers = new Map();
  let active = false;
  let fails = 0;
  let pausedUntil = 0;
  let listening = false;
  let watchdog = null;
  let lockouts = 0;      // pauses served since the last unlock: each doubles the next one
  let tripped = false;   // the fail-safe lock already fired for this activation
  const lockNow = opts.lockNow || (() => require('./away-failsafe.js').realLock());
  const startWatchdog = opts.startWatchdog || (() => require('./away-failsafe.js').startWatchdog());

  /** The overlay is gone or broken without an authorized unlock: lock the Mac for real, once, and end Away mode. */
  function failSafe(why) {
    if (!active || tripped) return false;
    tripped = true;
    try { Promise.resolve(lockNow(why)).catch(() => {}); } catch { /* best effort */ }
    opts.onFailSafe?.(why);
    teardown();
    return true;
  }

  const touchIdOk = () => { try { return platform === 'darwin' && !!systemPreferences?.canPromptTouchID?.(); } catch { return false; } };
  /** A way to unlock on this Mac without the phone: Touch ID or a PIN. */
  /** The fail-safe lock sends a System Events keystroke, which needs Accessibility. Mockable via opts.accessibilityOk. */
  const accessibilityOk = opts.accessibilityOk || (() => { try { return platform !== 'darwin' || systemPreferences?.isTrustedAccessibilityClient?.(false) !== false; } catch { return true; } });
  const hasLocalUnlock = () => touchIdOk() || !!getPinRecord();

  function cover(display) {
    if (covers.has(display.id) || !active) return;
    const b = display.bounds;
    const win = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height,
      frame: false, backgroundColor: '#000000', show: false, resizable: false, movable: false, minimizable: false,
      maximizable: false, closable: true, fullscreenable: true, skipTaskbar: true, focusable: true, hasShadow: false,
      kiosk: true,   // macOS: hides Dock/menu bar and disables process switching, force quit and session termination
      webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    covers.set(display.id, win);
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch { /* best effort */ }
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* best effort */ }
    try { win.setBounds(b); } catch { /* best effort */ }
    win.on('close', (e) => { if (active) e.preventDefault(); });   // Cmd+W and friends
    win.on('closed', () => { if (covers.get(display.id) === win) covers.delete(display.id); failSafe('overlay-closed'); });
    win.on('hide', () => failSafe('overlay-hidden'));
    win.on('minimize', () => failSafe('overlay-hidden'));
    win.webContents?.on?.('render-process-gone', () => failSafe('overlay-crashed'));
    win.webContents?.on?.('before-input-event', (e, input) => {   // swallow keys that would leave the cover
      if (active && input && (input.meta || input.alt || input.control) && /^(q|w|h|m|tab)$/i.test(input.key || '')) e.preventDefault();
    });
    win.once('ready-to-show', () => { try { win.show(); win.focus(); } catch { /* gone */ } });
    win.loadFile(PAGE, { query: { touchId: touchIdOk() ? '1' : '0', pin: getPinRecord() ? '1' : '0' } }).catch?.(() => {});
    try { win.show(); } catch { /* shown on ready-to-show */ }
  }

  function reconcile() {
    if (!active) return;
    try { reconcileNow(); } catch { failSafe('recover-failed'); }
  }
  function reconcileNow() {
    const ids = new Set(screen.getAllDisplays().map((d) => d.id));
    for (const [id, win] of [...covers]) if (!ids.has(id)) { covers.delete(id); try { win.removeAllListeners?.('closed'); win.destroy(); } catch { /* gone */ } }   // expected destroy: its 'closed' must not trip the fail-safe
    for (const d of screen.getAllDisplays()) {
      if (covers.has(d.id)) { try { covers.get(d.id).setBounds(d.bounds); } catch { /* gone */ } } else cover(d);
    }
  }
  const onDisplay = () => reconcile();

  function enable() {
    if (active) return { ok: true, on: true };
    if (!hasLocalUnlock()) return { ok: false, reason: 'no-unlock' };   // never lock the person out of their own Mac
    if (!accessibilityOk()) return { ok: false, reason: 'no-accessibility' };   // the real lock is an osascript keystroke
    try { watchdog = startWatchdog(); } catch { return { ok: false, reason: 'no-watchdog' }; }   // no fail-safe, no cover
    active = true; tripped = false;
    fails = 0; lockouts = 0; pausedUntil = 0;
    if (!listening) {
      listening = true;
      for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, onDisplay);
    }
    reconcile();
    opts.onChange?.(true);
    return { ok: true, on: true };
  }

  function teardown() {
    const was = active;
    active = false;
    try { watchdog?.stop(); } catch { /* gone */ }   // removing the state file is what tells the watchdog "authorized"
    watchdog = null;
    if (listening) {
      listening = false;
      for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.removeListener?.(ev, onDisplay);
    }
    for (const win of [...covers.values()]) { try { win.destroy(); } catch { /* gone */ } }
    covers.clear();
    if (was) opts.onChange?.(false);
  }

  function disable() {
    if (!active) return { ok: true, on: false };
    teardown();
    return { ok: true, on: false };
  }

  /** Local unlock attempt from a cover window: Touch ID first, else the PIN. */
  async function tryUnlock(pin) {
    if (!active) return { ok: true };
    // Touch ID is not subject to the PIN lockout: wrong PINs must not lock the owner out.
    if (!pin && touchIdOk()) {
      try { await systemPreferences.promptTouchID('unlock Agent Office'); disable(); return { ok: true }; } catch { return { ok: false, reason: 'cancelled' }; }
    }
    if (now() < pausedUntil) return { ok: false, reason: 'paused', retryMs: pausedUntil - now() };
    const rec = getPinRecord();
    if (!rec) return { ok: false, reason: 'no-pin' };
    if (verifyPin(pin, rec)) { lockouts = 0; disable(); return { ok: true }; }
    if (++fails >= MAX_FAILS) { fails = 0; const ms = pauseFor(lockouts++); pausedUntil = now() + ms; return { ok: false, reason: 'paused', retryMs: ms }; }
    return { ok: false, reason: 'wrong-pin' };
  }

  /** App 'will-quit' / 'quit' while still active (a quit that got past blockQuit): lock for real. */
  function onAppExit() { return failSafe('app-exit'); }

  /** Call first in app 'before-quit'. True = the quit was blocked. */
  function blockQuit(event) {
    if (!active) return false;
    event?.preventDefault?.();
    return true;
  }

  function register() {   // the cover page's IPC (register once, at app start)
    ipcMain?.handle('away:unlock', (_e, pin) => tryUnlock(typeof pin === 'string' ? pin : ''));
    ipcMain?.handle('away:info', () => ({ touchId: touchIdOk(), pin: !!getPinRecord() }));
  }

  return { enable, disable, onAppExit, failSafe, isActive: () => active, tryUnlock, blockQuit, register, hasLocalUnlock, coverCount: () => covers.size, app };
}

/**
 * A phone's away.set command. Only the paired, authenticated controller channel may pass `authed: true`
 * (src/link.js does, after the device-key handshake); anything else is refused.
 * @returns {'ok' | 'not-allowed' | 'no-unlock' | 'no-accessibility' | 'failed'}
 */
function handleAwayCommand(away, { authed, on }) {
  if (authed !== true) return 'not-allowed';
  if (typeof on !== 'boolean') return 'failed';
  const r = on ? away.enable() : away.disable();
  return r.ok ? 'ok' : r.reason === 'no-unlock' ? 'no-unlock' : r.reason === 'no-accessibility' ? 'no-accessibility' : 'failed';
}

/** away:set from the app window: it may turn Away on, never off (off needs Touch ID / PIN / phone). */
function rendererSet(away, on) { return on ? away.enable() : away.isActive() ? { ok: false, reason: 'not-allowed' } : { ok: true, on: false }; }

module.exports = { createAway, rendererSet, pauseFor, handleAwayCommand, hashPin, verifyPin, validPin, PIN_MIN, PIN_MAX, MAX_FAILS, PAUSE_MS };
