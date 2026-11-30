// Away mode on Windows. Ctrl+Alt+Del (the Secure Attention Sequence) cannot be blocked by any app, so the goal is
// to make a bypass useless rather than impossible:
//  - a watchdog process outside the app's process tree (a launcher spawns it detached and exits, so "End task" on
//    Agent Office does not take it along) heartbeats with the app through a state file in the user data dir;
//  - when the app dies, hangs or loses its covers while Away is on, the watchdog relaunches Agent Office with an Away
//    handoff (honoured only while that watchdog is alive and the handoff is fresh), and calls LockWorkStation when the
//    relaunch does not arrive within a few seconds (a real Windows lock keeps apps running);
//  - the app watches the watchdog back and respawns it, or locks, when it is killed;
//  - covers re-assert topmost/focus continuously (also after returning from the Ctrl+Alt+Del screen).
// A normal disable removes the state file: the watchdog sees that and exits without relaunching or locking.
// Everything with side effects is injectable so tests never spawn, relaunch or lock anything.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const STATE = 'state.json';     // written by the app: { active, pid, nonce, beat, covers, exe, args }
const DOG = 'dog.json';         // written by the watchdog: { pid, nonce }
const HANDOFF = 'handoff.json'; // written by the watchdog right before a relaunch: { nonce, at, dogPid }

const LIMITS = {
  staleMs: 5000,            // no heartbeat for this long: the app is hung
  coverGraceMs: 5000,       // Away on but zero covers for this long: the covers are gone
  adoptMs: 8000,            // the relaunched app must show up (adopt the state file) within this
  restoreMs: 30000,         // ... and have covers up again within this
  relaunchWindowMs: 300000, // at most maxRelaunches relaunches per window, then lock
  maxRelaunches: 3,
  handoffMaxAgeMs: 30000,   // an older handoff is stale and never restores Away
  dogGraceMs: 3000,         // app side: the watchdog may be missing this long (launcher still starting it)
};

const stateDir = (userData) => path.join(userData, 'away-watchdog');

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, v) { const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v)); fs.renameSync(tmp, f); }
function rm(f) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return /** @type {any} */ (e).code === 'EPERM'; }
}

/** The last-resort real lock. @param {{ run?: (cmd: string, args: string[], cb: (err: any) => void) => void }} [o] */
function lockWorkstation({ run = (c, a, cb) => execFile(c, a, { timeout: 5000, windowsHide: true }, cb) } = {}) {
  return new Promise((resolve) => run('rundll32.exe', ['user32.dll,LockWorkStation'], (err) => resolve(!err)));
}

/** @param {string} exe @param {string[]} args @param {{ spawnFn?: any, env?: any }} [o] */
function spawnDetached(exe, args, { spawnFn = spawn, env = process.env } = {}) {
  const child = spawnFn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true, env });
  child.on?.('error', () => {});
  child.unref?.();
  return child;
}

/** The relaunched app must not inherit the watchdog's node mode. */
function appEnv(env = process.env) { const e = { ...env }; delete e.ELECTRON_RUN_AS_NODE; return e; }

/**
 * The watchdog's decision core, one tick per second. Pure: all I/O is injected.
 * @param {{ nonce: string, selfPid: number, readState: () => any, removeState: () => void, removeHandoff: () => void,
 *   writeHandoff: (h: any) => void, alive: (pid: number) => boolean, kill: (pid: number) => void, relaunch: (s: any) => boolean,
 *   lock: () => void, now: () => number, limits?: Partial<typeof LIMITS> }} d
 */
function createWatchdog(d) {
  const L = { ...LIMITS, ...(d.limits || {}) };
  /** @type {{ oldPid: number, at: number, seen: boolean } | null} */
  let pending = null;
  /** @type {number | null} */
  let bareSince = null;
  /** @type {number[]} */
  let relaunches = [];
  const finish = (why, lock) => {
    if (lock) { try { d.lock(); } catch { /* best effort */ } }
    d.removeState(); d.removeHandoff();
    return { done: true, why };
  };
  function tick() {
    const s = d.readState();
    // A normal disable removed the file (or a newer activation replaced it): authorized, exit quietly.
    if (!s || s.active !== true || s.nonce !== d.nonce) { if (!s || s.nonce === d.nonce) d.removeHandoff(); return { done: true, why: 'disarmed' }; }
    const t = d.now();
    const fresh = typeof s.beat === 'number' && t - s.beat <= L.staleMs;
    if (pending) {
      if (s.pid !== pending.oldPid && d.alive(s.pid)) pending.seen = true;
      if (pending.seen && s.pid !== pending.oldPid && fresh && s.covers > 0) { pending = null; bareSince = null; return { done: false, why: 'restored' }; }
      if (!pending.seen && t - pending.at > L.adoptMs) return finish('relaunch-failed', true);
      if (t - pending.at > L.restoreMs) return finish('restore-failed', true);
      return { done: false, why: 'waiting' };
    }
    if (s.covers > 0) bareSince = null; else if (bareSince === null) bareSince = t;
    const dead = !d.alive(s.pid);
    const bare = bareSince !== null && t - bareSince > L.coverGraceMs;
    if (!dead && fresh && !bare) return { done: false, why: 'ok' };
    if (!dead) { try { d.kill(s.pid); } catch { /* gone */ } }   // hung or bare: a live instance would hold the single-instance lock
    relaunches = relaunches.filter((x) => t - x < L.relaunchWindowMs);
    if (relaunches.length >= L.maxRelaunches) return finish('too-many-relaunches', true);
    relaunches.push(t);
    d.writeHandoff({ nonce: s.nonce, at: t, dogPid: d.selfPid });
    pending = { oldPid: s.pid, at: t, seen: false };
    let ok = false;
    try { ok = d.relaunch(s) !== false; } catch { ok = false; }
    if (!ok) return finish('relaunch-failed', true);
    return { done: false, why: dead ? 'relaunching' : 'relaunching-hung' };
  }
  return { tick };
}

/** The watchdog process body (away-watchdog-win.js --run <dir>). */
function runWatchdog(dir, { exit = (c) => process.exit(c), intervalMs = 1000 } = {}) {
  const sf = path.join(dir, STATE); const df = path.join(dir, DOG); const hf = path.join(dir, HANDOFF);
  const s0 = readJson(sf);
  if (!s0 || s0.active !== true || typeof s0.nonce !== 'string') return exit(0);
  writeJson(df, { pid: process.pid, nonce: s0.nonce });
  const dog = createWatchdog({
    nonce: s0.nonce, selfPid: process.pid, now: Date.now, alive: pidAlive,
    readState: () => readJson(sf), removeState: () => rm(sf), removeHandoff: () => rm(hf), writeHandoff: (h) => writeJson(hf, h),
    kill: (pid) => { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); },
    relaunch: (s) => { if (typeof s.exe !== 'string' || !s.exe) return false; spawnDetached(s.exe, Array.isArray(s.args) ? s.args : [], { env: appEnv() }); return true; },
    lock: () => { lockWorkstation(); },
  });
  const timer = setInterval(() => {
    let r; try { r = dog.tick(); } catch { return; }
    if (!r.done) return;
    clearInterval(timer);
    const mine = readJson(df); if (!mine || mine.pid === process.pid) rm(df);
    setTimeout(() => exit(0), 1500);   // let a LockWorkStation call finish
  }, intervalMs);
}

/**
 * App start (first instance only): honour an Away handoff only when the watchdog that wrote it is alive, its nonce
 * matches the state file and it is fresh. Then adopt the state at once (the watchdog sees the relaunch arrived).
 * Anything else is stale: remove it all, which makes any leftover watchdog exit without acting.
 */
function takeHandoff(dir, { now = Date.now(), alive = pidAlive, pid = process.pid } = {}) {
  const sf = path.join(dir, STATE); const hf = path.join(dir, HANDOFF); const df = path.join(dir, DOG);
  const h = readJson(hf); const s = readJson(sf); const dog = readJson(df);
  rm(hf);
  const ok = !!(h && s && dog && s.active === true && typeof s.nonce === 'string' && h.nonce === s.nonce && dog.nonce === s.nonce
    && dog.pid === h.dogPid && typeof h.at === 'number' && now >= h.at && now - h.at <= LIMITS.handoffMaxAgeMs && alive(dog.pid));
  if (!ok) { rm(sf); rm(df); return null; }
  try { writeJson(sf, { ...s, pid, beat: now, covers: 0 }); } catch { return null; }
  return { nonce: s.nonce };
}

/** Removes every watchdog file (the watchdog exits on its next tick). */
function disarm(dir) { for (const f of [STATE, HANDOFF, DOG]) rm(path.join(dir, f)); }

/**
 * App side: writes the state file, starts the detached watchdog (or adopts the running one after a handoff), beats
 * every second with the cover count and respawns the watchdog when it is killed (3 per minute, then lockNow).
 * Returns { stop() } — stop is the authorized disable.
 */
function startWinWatchdog(o) {
  const { dir, exe, args = [], getCovers = () => 1, adopt = null, lockNow = () => lockWorkstation(), spawnFn = spawn, now = Date.now,
    alive = pidAlive, intervalMs = 1000, pid = process.pid, execPath = process.execPath, script = path.join(__dirname, 'away-watchdog-win.js'),
    setIntervalFn = setInterval, clearIntervalFn = clearInterval } = o;
  fs.mkdirSync(dir, { recursive: true });
  const sf = path.join(dir, STATE); const df = path.join(dir, DOG);
  const nonce = adopt?.nonce || require('crypto').randomBytes(16).toString('hex');
  const beat = () => writeJson(sf, { active: true, pid, nonce, beat: now(), covers: getCovers(), exe, args });
  const launch = () => spawnDetached(execPath, [script, '--launch', dir], { spawnFn, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  beat();
  if (!adopt) launch();
  let seenAt = now();
  /** @type {number[]} */
  let respawns = [];
  let stopped = false;
  let timer = null;
  const check = () => {
    if (stopped) return;
    try { beat(); } catch { /* next tick */ }
    const d = readJson(df);
    if (d && d.nonce === nonce && alive(d.pid)) { seenAt = now(); return; }
    const t = now();
    if (t - seenAt < LIMITS.dogGraceMs) return;
    respawns = respawns.filter((x) => t - x < 60_000);
    if (respawns.length >= 3) { stopped = true; clearIntervalFn(timer); try { lockNow('watchdog-gone'); } catch { /* best effort */ } return; }
    respawns.push(t); seenAt = t;
    try { launch(); } catch { /* retried next time */ }
  };
  timer = setIntervalFn(check, intervalMs); timer?.unref?.();
  return {
    file: sf, nonce, check,
    stop() {
      stopped = true; clearIntervalFn(timer);
      rm(sf); rm(path.join(dir, HANDOFF));
      const d = readJson(df); if (!d || d.nonce === nonce) rm(df);
    },
  };
}

// --- cover hardening -------------------------------------------------------------------------------------------
/** Shortcuts RegisterHotKey may take from the shell while Away is on. Reserved ones (Win+L, Ctrl+Alt+Del, often Alt+Tab) just fail to register. */
const BLOCKED_KEYS = ['Alt+Tab', 'Alt+Shift+Tab', 'Alt+Escape', 'Control+Escape', 'Control+Shift+Escape', 'Super+Tab', 'Super+D', 'Super+M',
  'Super+Shift+M', 'Super+E', 'Super+R', 'Super+X', 'Super+I', 'Super+S', 'Super+A', 'Super+N', 'Super+B', 'Super+V', 'Super+Up',
  'Super+Down', 'Super+Left', 'Super+Right', 'Super+Home', 'Super+Comma', 'Super+Control+D', 'Super+Control+Left', 'Super+Control+Right'];
/** @type {string[]} */
let heldKeys = [];
/** @returns {string[]} the accelerators actually held */
function blockKeys(globalShortcut, on) {
  if (!on) { for (const k of heldKeys) { try { globalShortcut?.unregister?.(k); } catch { /* gone */ } } heldKeys = []; return heldKeys; }
  for (const k of BLOCKED_KEYS) {
    if (heldKeys.includes(k)) continue;
    try { if (globalShortcut?.register?.(k, () => {}) !== false && globalShortcut?.isRegistered?.(k) !== false) heldKeys.push(k); } catch { /* reserved */ }
  }
  return heldKeys;
}

const hardened = new Set();
/**
 * Keeps one cover on top: skipTaskbar, 'screen-saver' level re-asserted with moveTop every intervalMs and on blur, focus
 * taken back when it is outside the covers (Task Manager, the window that was in front before Ctrl+Alt+Del ...).
 * @param {any} win @param {{ isActive: () => boolean, getFocused?: () => any, intervalMs?: number, setIntervalFn?: any, clearIntervalFn?: any }} o
 */
function hardenCover(win, { isActive, getFocused = () => null, intervalMs = 500, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  hardened.add(win);
  try { win.setSkipTaskbar?.(true); } catch { /* best effort */ }
  let timer = null;
  const reassert = () => {
    if (win.isDestroyed?.() || !isActive()) { clearIntervalFn(timer); hardened.delete(win); return false; }
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop?.();
      if (win.isVisible?.() === false) win.show();
      const f = getFocused();
      if (!f || !hardened.has(f)) win.focus();
    } catch { /* gone */ }
    return true;
  };
  timer = setIntervalFn(reassert, intervalMs); timer?.unref?.();
  win.on?.('blur', () => { const t = setTimeout(reassert, 50); t.unref?.(); });
  win.on?.('closed', () => { clearIntervalFn(timer); hardened.delete(win); });
  win.webContents?.on?.('before-input-event', (e, input) => {   // Alt+F4, Alt+Space (system menu), Alt+Tab/Esc, a lone Win key
    if (isActive() && input && ((input.alt && /^(F4| |Tab|Escape)$/.test(input.key || '')) || input.key === 'Meta')) e.preventDefault();
  });
  return reassert;
}

module.exports = { LIMITS, BLOCKED_KEYS, STATE, DOG, HANDOFF, stateDir, appEnv, blockKeys, createWatchdog, disarm, hardenCover, lockWorkstation, pidAlive, runWatchdog, spawnDetached, startWinWatchdog, takeHandoff };
