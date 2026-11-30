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

const ESCAPE_KEY = 'CommandOrControl+Alt+Control+U';   // emergency local unlock prompt (Touch ID or PIN box)
const KIOSK_ANCHOR_TITLE = 'Away kiosk anchor';   // macOS: the hidden window that owns the kiosk presentation options
const PAGE = path.join(__dirname, 'away.html');
const PRELOAD = path.join(__dirname, 'away-preload.js');

/**
 * @param {{ BrowserWindow: any, screen: any, systemPreferences?: any, app: any, ipcMain?: any, platform?: string, now?: () => number }} electron
 * @param {{ getPinRecord?: () => string | null, onChange?: (on: boolean) => void, lockNow?: (why: string) => any, startWatchdog?: () => any, onFailSafe?: (why: string) => void }} [opts]
 */
/** Lockout length after the n-th run of MAX_FAILS wrong PINs: 30 s, 60 s, 120 s ... capped at 1 h. */
function pauseFor(n) { return Math.min(PAUSE_MS * 2 ** n, 3_600_000); }

function createAway(electron, opts = {}) {
  const { BrowserWindow, screen, systemPreferences, app, ipcMain, globalShortcut, powerSaveBlocker } = electron;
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
  let healthy = false;   // a cover finished loading once: only then is the watchdog armed and a failure a respawn instead of an abort
  let respawns = [];     // timestamps of recent cover respawns (max 3 per minute)
  let blockers = [];     // powerSaveBlocker ids held while Away is on
  let session = 0;       // bumped on enable and teardown: a Touch ID result from an older session is ignored
  let promptId = 0;
  let prompting = false; // a Touch ID prompt is open (one at a time)
  let promptTimer = null;
  const promptTimeoutMs = opts.promptTimeoutMs ?? 30_000;
  let tripped = false;   // the fail-safe lock already fired for this activation
  const mac = platform === 'darwin';
  let settleTimers = [];  // delayed re-asserts after enable / first show
  const settleMs = opts.settleMs ?? [0, 300];
  let kioskAnchor = null; // macOS: hidden content-less window that alone owns the app-global kiosk presentation options
  let kioskLost = false;  // the anchor died while Away was on: never re-take kiosk (a new owner would save kiosk as its "restore" state)
  const graceMs = opts.graceMs ?? 1500;          // another app may keep the keyboard this long (automation, system dialogs)
  const stealCap = opts.stealCap ?? 5;           // at most this many focus steals ...
  const stealWindowMs = opts.stealWindowMs ?? 10_000;   // ... per this window, then
  const stealBackoffMs = opts.stealBackoffMs ?? 10_000; // back off this long
  let graceTimer = null;
  let steals = [];
  let backoffUntil = 0;
  const lockNow = opts.lockNow || (() => require('./away-failsafe.js').realLock());
  const startWatchdog = opts.startWatchdog || (() => require('./away-failsafe.js').startWatchdog());

  /** The overlay is gone or broken without an authorized unlock: lock the Mac for real, once, and end Away mode. */
  function failSafe(why) {
    if (!active || tripped) return false;
    tripped = true;
    teardown();   // covers first: they must never outlive Away, whatever the lock does next
    try { Promise.resolve(lockNow(why)).catch(() => {}); } catch { /* best effort */ }
    opts.onFailSafe?.(why);
    return true;
  }

  /** A cover died or never loaded. Before any cover ever loaded: abort without a lock. After: respawn (3 per minute), then the real lock. */
  function coverFailed(display, win, why, alreadyGone = false) {
    if (!active || covers.get(display.id) !== win) return;
    covers.delete(display.id);
    if (!alreadyGone) destroyCover(win);
    if (!healthy) return void abort(why);
    const t = now();
    respawns = respawns.filter((x) => t - x < 60_000);
    if (respawns.length >= 3) return void failSafe(why);
    respawns.push(t);
    try { cover(display); } catch { retryCover(display, why); }
  }

  /** Creating a cover threw: charge the same 3-per-minute respawn budget; only an exhausted budget locks for real. */
  function retryCover(display, why) {
    if (!active) return;
    const stray = covers.get(display.id);
    if (stray) { covers.delete(display.id); destroyCover(stray); }
    if (!healthy) return void abort(why);
    const t = now();
    respawns = respawns.filter((x) => t - x < 60_000);
    if (respawns.length >= 3) return void failSafe(why);
    respawns.push(t);
    try { cover(display); } catch { retryCover(display, why); }
  }

  /** First loaded cover: only now does the detached watchdog arm (it never runs against a cover that never worked). */
  function heartbeat() {
    if (!active || healthy) return;
    healthy = true;
    try { watchdog = startWatchdog(); } catch { abort('no-watchdog'); }
  }

  /** The cover itself is broken: end Away without a real lock (nothing was hidden behind it that needs protecting). */
  function abort(why) {
    if (!active) return false;
    tripped = true;
    teardown();
    opts.onFailSafe?.(why);
    return true;
  }

  /** Releases a cover completely (kiosk presentation options, level, listeners) and destroys it; its 'closed' is expected. */
  function destroyCover(win) {
    try { win.removeAllListeners?.('closed'); win.removeAllListeners?.('hide'); win.removeAllListeners?.('minimize'); win.removeAllListeners?.('close'); } catch { /* gone */ }
    for (const fn of [() => { if (!mac) win.setKiosk?.(false); }, () => { if (!mac) win.setFullScreen?.(false); }, () => win.setAlwaysOnTop?.(false), () => win.hide?.(), () => win.destroy()]) { try { fn(); } catch { /* gone */ } }
  }

  const touchIdOk = () => { try { return platform === 'darwin' && !!systemPreferences?.canPromptTouchID?.(); } catch { return false; } };
  /** A way to unlock on this Mac without the phone: Touch ID or a PIN. */
  /** The fail-safe lock sends a System Events keystroke, which needs Accessibility. Mockable via opts.accessibilityOk. */
  const accessibilityOk = opts.accessibilityOk || (() => { try { return platform !== 'darwin' || systemPreferences?.isTrustedAccessibilityClient?.(false) !== false; } catch { return true; } });
  const hasLocalUnlock = () => touchIdOk() || !!getPinRecord();

  /** Topmost level for a cover: above every app window, the Dock and the menu bar. */
  function raise(win) {
    try { win.setAlwaysOnTop(true, 'screen-saver', 1); } catch { /* gone */ }
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* best effort */ }
  }

  /**
   * macOS: kiosk presentation options (hide Dock and menu bar, no Cmd+Tab, no force quit, no log out) without native
   * fullscreen. They are app-global and only take effect while the app is active. They are held by one hidden window
   * with no page that is not a cover, so a cover dying or respawning never touches them. Electron's setKiosk(true) saves
   * the current options as the ones to restore, so a second owner taking over after a death would save the kiosk
   * options themselves and leave the Mac stuck in them after Away. If the anchor ever dies, kiosk is not taken again.
   */
  function holdKiosk() {
    if (!mac || !active || kioskAnchor || kioskLost) return;
    let w;
    try {
      w = new BrowserWindow({ title: KIOSK_ANCHOR_TITLE, show: false, frame: false, fullscreenable: false, fullscreen: false, roundedCorners: false, focusable: false, skipTaskbar: true, width: 1, height: 1 });
    } catch { return; }
    kioskAnchor = w;
    w.on?.('close', (e) => { if (active) e.preventDefault(); });
    w.on?.('closed', () => { if (kioskAnchor === w) { kioskAnchor = null; if (active) kioskLost = true; } });
    w.on?.('enter-full-screen', () => { try { w.setFullScreen(false); } catch { /* gone */ } });
    try { w.setKiosk?.(true); } catch { /* best effort */ }
  }
  /** Teardown: give the Mac back its normal presentation (options restored by the owner, Dock icon shown). */
  function releaseKiosk() {
    const w = kioskAnchor; kioskAnchor = null;
    if (w) {
      try { w.removeAllListeners?.('closed'); w.removeAllListeners?.('close'); } catch { /* gone */ }
      try { w.setKiosk?.(false); } catch { /* destroyed */ }
      try { w.destroy?.(); } catch { /* gone */ }
    }
    // Only when hidden: dock.show() on a visible Dock bounces focus.
    if (mac) { try { if (app?.dock?.isVisible?.() !== true) Promise.resolve(app?.dock?.show?.()).catch(() => {}); } catch { /* best effort */ } }
    if (kioskLost) (opts.log || console.warn)('[away] kiosk anchor was lost while Away was on; Dock and menu bar options may be left over');
    kioskLost = false;
  }

  /** The cover that should own keyboard focus: the one already focused, else the first. */
  function primaryCover() {
    let f = null; try { f = BrowserWindow.getFocusedWindow?.() ?? null; } catch { /* none */ }
    const all = [...covers.values()];
    return all.includes(f) ? f : all[0] || null;
  }

  /**
   * Puts the covers back in charge: topmost level on every display, the app active (it may have been switched away
   * from), kiosk options held, and keyboard focus on one cover. Not while a Touch ID prompt is up (it must stay on top).
   */
  function reassert(target) {
    if (!active || prompting) return;
    for (const w of covers.values()) raise(w);
    if (mac) { try { app?.focus?.({ steal: true }); } catch { /* best effort */ } holdKiosk(); }
    const w = target && [...covers.values()].includes(target) ? target : primaryCover();
    if (!w) return;
    try { w.show(); w.moveTop?.(); w.focus(); } catch { /* gone */ }
  }

  /** Re-raise every cover without taking the keyboard (mouse is blocked by the level alone). */
  function raiseAll() {
    for (const w of covers.values()) {
      raise(w);
      // show() activates the whole app on macOS (focus stolen at once, grace and cap bypassed): hidden covers use showInactive().
      try { if (w.isVisible?.() === true) w.moveTop?.(); else w.showInactive?.(); } catch { /* gone */ }
    }
  }

  /**
   * Another app took the keyboard: covers go back on top at once, but the focus steal waits graceMs (restarted while
   * activations keep coming) so agent/FortiClient automation and system dialogs can finish, and is capped at stealCap
   * per stealWindowMs, then backs off stealBackoffMs.
   */
  function stealSoon(target) {
    if (!active || prompting) return;
    raiseAll();
    clearTimeout(graceTimer);
    const t = now();
    const wait = Math.max(graceMs, backoffUntil - t);
    graceTimer = setTimeout(() => {
      graceTimer = null;
      if (!active || prompting) return;
      const t2 = now();
      if (t2 < backoffUntil) return void stealSoon(target);
      steals = steals.filter((x) => t2 - x < stealWindowMs);
      if (steals.length >= stealCap) { backoffUntil = t2 + stealBackoffMs; steals = []; return void stealSoon(target); }
      steals.push(t2);
      reassert(target);
    }, wait);
    graceTimer.unref?.();
  }
  const onResignActive = () => stealSoon(primaryCover());
  const onBecomeActive = () => { clearTimeout(graceTimer); graceTimer = null; };

  /**
   * First enable after app start: the app is often not active (turned on from the phone while another app is
   * frontmost) and a window's first show does not raise it above other apps. Level, Spaces, activation and focus are
   * applied again after the window really is on screen: on the next tick and once more a little later.
   */
  function settle() {
    for (const ms of settleMs) {
      const t = setTimeout(() => { settleTimers = settleTimers.filter((x) => x !== t); reassert(primaryCover()); }, ms);
      t.unref?.(); settleTimers.push(t);
    }
  }

  function cover(display) {
    if (covers.has(display.id) || !active) return;
    const b = display.bounds;
    const win = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height,
      frame: false, backgroundColor: '#000000', show: false, resizable: false, movable: false, minimizable: false,
      maximizable: false, closable: true, skipTaskbar: true, focusable: true, hasShadow: false,
      // macOS: never native fullscreen or kiosk-at-construction. Both put the cover into its own fullscreen Space, away
      // from where the person is looking, and AppKit then manages its level. A borderless, non-fullscreenable window
      // sized to the display at screen-saver level covers everything instead; holdKiosk() adds the presentation options.
      fullscreenable: !mac,
      kiosk: !mac,
      ...(mac ? { fullscreen: false, roundedCorners: false, enableLargerThanScreen: true } : {}),
      webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    covers.set(display.id, win);
    try { opts.onCover?.(win); } catch { /* best effort */ }   // platform hardening (Windows: src/away-win.js)
    raise(win);
    // skipTransformProcessType: the default flips the app to a UIElement (Dock hidden for good) and deactivates it,
    // which silently voids the kiosk presentation options: Dock, menu bar and Cmd+Tab kept working (1.1.12 report).
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* best effort */ }
    if (mac) {
      try { win.setFullScreenable?.(false); } catch { /* best effort */ }
      // Belt and braces: if anything still takes the cover into native fullscreen (its own Space), bring it back.
      win.on('enter-full-screen', () => { if (covers.get(display.id) === win) { try { win.setFullScreen(false); } catch { /* gone */ } } });
      win.on('leave-full-screen', () => { if (covers.get(display.id) === win) { try { win.setBounds(display.bounds); } catch { /* gone */ } raise(win); } });
    }
    try { win.setBounds(b); } catch { /* best effort */ }
    win.on('close', (e) => { if (active) e.preventDefault(); });   // Cmd+W and friends
    // Only a genuine death of an expected-alive cover counts (expected destroys remove 'closed' first).
    win.on('closed', () => { if (covers.get(display.id) === win) coverFailed(display, win, 'overlay-closed', true); });
    // hide / minimize / blur are NOT failures: bring the cover back instead (blur not while the Touch ID prompt is up).
    const reshow = () => { if (active && covers.get(display.id) === win && win.isVisible?.() !== true) { try { win.show(); } catch { /* gone */ } } };
    win.on('hide', reshow);
    win.on('minimize', reshow);
    win.on('blur', () => {
      if (!active || prompting || covers.get(display.id) !== win) return;
      let other = null; try { other = BrowserWindow.getFocusedWindow?.() ?? null; } catch { /* none */ }
      if (other && other !== win && [...covers.values()].includes(other)) return;   // focus moved to another cover: no multi-display fight
      stealSoon(win);
    });
    win.webContents?.on?.('render-process-gone', () => coverFailed(display, win, 'overlay-crashed'));
    win.webContents?.on?.('did-finish-load', () => heartbeat());
    // A cover that could not be shown (page or preload failed) has no unlock UI: abort cleanly, state off, and never lock.
    win.webContents?.on?.('did-fail-load', (_e, _code, _d, _u, isMainFrame) => { if (isMainFrame !== false) coverFailed(display, win, 'overlay-load-failed'); });
    win.webContents?.on?.('preload-error', () => coverFailed(display, win, 'overlay-load-failed'));
    win.webContents?.on?.('before-input-event', (e, input) => {   // swallow keys that would leave the cover
      if (active && input && (input.meta || input.alt || input.control) && /^(q|w|h|m|tab)$/i.test(input.key || '')) e.preventDefault();
    });
    win.once('ready-to-show', () => { if (prompting) { try { win.show(); } catch { /* gone */ } } else { reassert(win); settle(); } });
    win.on('show', () => { if (!prompting && covers.get(display.id) === win) { raise(win); try { win.moveTop?.(); } catch { /* gone */ } } });
    win.loadFile(PAGE, { query: { touchId: touchIdOk() ? '1' : '0', pin: getPinRecord() ? '1' : '0' } }).catch?.(() => {});
    try { win.show(); } catch { /* shown on ready-to-show */ }
  }

  function reconcile() {
    if (!active) return;
    try { reconcileNow(); } catch { retryCoverAll(); }
  }
  function reconcileNow() {
    const ids = new Set(screen.getAllDisplays().map((d) => d.id));
    for (const [id, win] of [...covers]) if (!ids.has(id)) { covers.delete(id); destroyCover(win); }   // expected destroy: its 'closed' must not trip the fail-safe
    for (const d of screen.getAllDisplays()) {
      if (covers.has(d.id)) { try { covers.get(d.id).setBounds(d.bounds); } catch { /* gone */ } } else { try { cover(d); } catch { retryCover(d, 'recover-failed'); } }
    }
  }
  const retryCoverAll = () => { try { reconcileNow(); } catch { failSafe('recover-failed'); } };   // reconcileNow itself failed outside cover creation
  const onDisplay = () => reconcile();

  function enable() {
    if (active) return { ok: true, on: true };
    if (!getPinRecord()) return { ok: false, reason: 'no-pin' };   // a PIN is mandatory (Touch ID alone is not enough): never lock the person out of their own Mac
    if (!accessibilityOk()) return { ok: false, reason: 'no-accessibility' };   // the real lock is an osascript keystroke
    active = true; tripped = false; healthy = false; respawns = []; prompting = false; session++;
    fails = 0; lockouts = 0; pausedUntil = 0;
    if (!listening) {
      listening = true;
      for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, onDisplay);
    }
    try { globalShortcut?.register?.(ESCAPE_KEY, () => { if (active) tryUnlock(''); }); } catch { /* best effort */ }   // emergency local escape
    try {   // keep macOS awake (no display sleep, so no screensaver or password-after-sleep lock) while the covers are up
      blockers = ['prevent-display-sleep', 'prevent-app-suspension'].map((k) => powerSaveBlocker?.start?.(k)).filter((x) => x !== undefined);
    } catch { /* best effort */ }
    try { reconcileNow(); } catch { teardown(); return { ok: false, reason: 'failed' }; }   // a cover that cannot even be created: no lock
    if (!active) return { ok: false, reason: 'failed' };
    if (mac) { try { app?.on?.('did-resign-active', onResignActive); app?.on?.('did-become-active', onBecomeActive); } catch { /* best effort */ } }   // another app came forward: take it back after a grace period
    reassert(primaryCover());
    settle();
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
    try { globalShortcut?.unregister?.(ESCAPE_KEY); } catch { /* gone */ }
    try { app?.removeListener?.('did-resign-active', onResignActive); app?.removeListener?.('did-become-active', onBecomeActive); } catch { /* gone */ }
    clearTimeout(graceTimer); graceTimer = null; steals = []; backoffUntil = 0;
    clearTimeout(promptTimer); promptTimer = null; prompting = false; session++;
    for (const t of settleTimers) clearTimeout(t);
    settleTimers = [];
    for (const id of blockers) { try { powerSaveBlocker?.stop?.(id); } catch { /* gone */ } }
    blockers = [];
    const leftover = covers.size > 0;
    for (const win of [...covers.values()]) destroyCover(win);
    covers.clear();
    releaseKiosk();
    if (was || leftover) opts.onChange?.(false);
  }

  /** Always ends Away: even when the state diverged (not active, covers left), covers go and the true state is pushed. */
  function disable() {
    const was = active;
    const leftover = covers.size > 0;
    teardown();   // pushes the false state itself when Away was on or covers were left
    if (!was && !leftover) opts.onChange?.(false);
    return { ok: true, on: false };
  }

  /** Touch ID dialogs sit below a screen-saver-level cover: drop to 'floating' while the prompt is up. Kiosk stays on. */
  function setCoverLevel(level) {
    for (const win of covers.values()) { try { win.setAlwaysOnTop(true, level, level === 'screen-saver' ? 1 : 0); } catch { /* gone */ } }
  }
  /** After the prompt: back to screen-saver level, app active and a cover focused (the prompt took both away). */
  function restoreCovers(steal = true) {
    clearTimeout(promptTimer); promptTimer = null;
    if (!active) return;
    setCoverLevel('screen-saver');
    if (steal) reassert(primaryCover());   // the prompt is gone: take the keyboard back
  }

  /** Local unlock attempt from a cover window: Touch ID first, else the PIN. */
  async function tryUnlock(pin) {
    if (!active) return { ok: true };
    // Touch ID is not subject to the PIN lockout: wrong PINs must not lock the owner out.
    if (!pin && touchIdOk()) {
      if (prompting) return { ok: false, reason: 'busy' };   // one prompt at a time: a second hotkey or click is ignored
      prompting = true;
      const mySession = session; const myPrompt = ++promptId;
      const stale = () => session !== mySession || promptId !== myPrompt;
      setCoverLevel('floating');
      promptTimer = setTimeout(() => { if (stale()) return; prompting = false; restoreCovers(false); }, promptTimeoutMs); promptTimer.unref?.();   // never leave the covers low (or the prompt flag set) for long; no focus steal: the prompt may still be up
      try { await systemPreferences.promptTouchID('unlock Agent Office'); } catch { if (!stale()) { prompting = false; restoreCovers(); } return { ok: false, reason: 'cancelled' }; }
      if (stale()) return { ok: false, reason: 'stale' };   // Away was turned off/on (or the prompt timed out) meanwhile
      prompting = false; disable(); return { ok: true };
    }
    if (!pin && !touchIdOk()) { for (const w of covers.values()) { try { w.show(); w.focus(); w.webContents.send?.('away:focus-pin'); } catch { /* gone */ } } return { ok: false, reason: 'no-pin-given' }; }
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

  return { abort, enable, disable, onAppExit, failSafe, isActive: () => active, tryUnlock, blockQuit, register, hasLocalUnlock, coverCount: () => covers.size, app };
}

/**
 * A phone's away.set command. Only the paired, authenticated controller channel may pass `authed: true`
 * (src/link.js does, after the device-key handshake); anything else is refused.
 * @returns {'ok' | 'not-allowed' | 'no-pin' | 'no-unlock' | 'no-accessibility' | 'failed'}
 */
function handleAwayCommand(away, { authed, on }) {
  if (authed !== true) return 'not-allowed';
  if (typeof on !== 'boolean') return 'failed';
  const r = on ? away.enable() : away.disable();
  return r.ok ? 'ok' : r.reason === 'no-pin' ? 'no-pin' : r.reason === 'no-unlock' ? 'no-unlock' : r.reason === 'no-accessibility' ? 'no-accessibility' : 'failed';
}

/** away:set from the app window: it may turn Away on, never off (off needs Touch ID / PIN / phone). */
function rendererSet(away, on) { return on ? away.enable() : away.isActive() ? { ok: false, reason: 'not-allowed' } : { ok: true, on: false }; }

module.exports = { ESCAPE_KEY, KIOSK_ANCHOR_TITLE, createAway, rendererSet, pauseFor, handleAwayCommand, hashPin, verifyPin, validPin, PIN_MIN, PIN_MAX, MAX_FAILS, PAUSE_MS };
