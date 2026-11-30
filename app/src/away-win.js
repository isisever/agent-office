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
const { spawn, execFile, execFileSync } = require('child_process');

const STATE = 'state.json';     // written by the app: { active, pid, nonce, beat, covers, displays, exe, args }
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
  dogGraceMs: 3000,         // app side: before it was first seen, the watchdog may be missing this long (launcher starting)
  missingReadsToDisarm: 3,  // consecutive missing/unreadable state reads before the watchdog exits "disarmed"
  gapMs: 3000,              // a tick gap longer than this (sleep, clock jump) re-syncs instead of judging
  killWaitMs: 10000,        // a killed hung app must be gone within this before the relaunch, else lock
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

/** taskkill arguments: only the main pid, never /T (that would take every agent terminal along). */
const killArgs = (pid) => ['/PID', String(pid), '/F'];

/** Monotonic milliseconds (not moved by wall-clock changes). */
const monoNow = () => Number(process.hrtime.bigint() / 1000000n);

/**
 * The watchdog's decision core, one tick per second. Pure: all I/O is injected.
 * Staleness is judged on the watchdog's own monotonic clock (when did the beat value last change), never by comparing
 * wall-clock timestamps across processes. Any tick gap > gapMs (sleep, hibernate, a wall-clock jump) only re-syncs.
 * A hung app is killed (main pid only) and the relaunch waits until that pid is really gone.
 * @param {{ nonce: string, selfPid: number, readState: () => any, removeState: () => void, removeHandoff: () => void,
 *   writeHandoff: (h: any) => void, alive: (pid: number) => boolean, kill: (pid: number) => void, relaunch: (s: any) => boolean,
 *   lock: () => void, now: () => number, mono?: () => number, limits?: Partial<typeof LIMITS> }} d
 */
function createWatchdog(d) {
  const L = { ...LIMITS, ...(d.limits || {}) };
  const mono = d.mono || d.now;
  /** @type {{ oldPid: number, at: number, seen: boolean } | null} */
  let pending = null;
  /** @type {{ pid: number, at: number, s: any } | null} */
  let killing = null;
  /** @type {number | null} */
  let bareSince = null;
  /** @type {number[]} */
  let relaunches = [];
  /** @type {any} */
  let lastBeat;
  let beatSeenAt = 0;
  /** @type {number | null} */
  let lastMono = null;
  /** @type {number | null} */
  let lastWall = null;
  let missingReads = 0;   // consecutive missing/unreadable state reads (one glitch must not disarm)
  const finish = (why, lock) => {
    if (lock) { try { d.lock(); } catch { /* best effort */ } }
    d.removeState(); d.removeHandoff();
    return { done: true, why };
  };
  const relaunch = (s, m, why) => {
    relaunches.push(m);
    d.writeHandoff({ nonce: s.nonce, at: d.now(), dogPid: d.selfPid });
    pending = { oldPid: s.pid, at: m, seen: false };
    let ok = false;
    try { ok = d.relaunch(s) !== false; } catch { ok = false; }
    if (!ok) return finish('relaunch-failed', true);
    return { done: false, why };
  };
  function tick() {
    const s = d.readState();
    if (!s) {
      if (++missingReads < (L.missingReadsToDisarm ?? 3)) return { done: false, why: 'state-missing' };
      d.removeHandoff(); return { done: true, why: 'disarmed' };
    }
    missingReads = 0;
    // A normal disable removed the file (or a newer activation replaced it): authorized, exit quietly.
    if (s.active !== true || s.nonce !== d.nonce) { if (s.nonce === d.nonce) d.removeHandoff(); return { done: true, why: 'disarmed' }; }
    const m = mono(); const w = d.now();
    const gap = lastMono !== null && lastWall !== null && (m - lastMono > L.gapMs || Math.abs(w - lastWall) > L.gapMs);
    lastMono = m; lastWall = w;
    if (s.beat !== lastBeat) { lastBeat = s.beat; beatSeenAt = m; }
    if (gap) {   // woke from sleep or the clock jumped: restart every timer, judge nothing this tick
      beatSeenAt = m; bareSince = null;
      if (pending) pending.at = m;
      if (killing) killing.at = m;
      return { done: false, why: 'resync' };
    }
    const fresh = m - beatSeenAt <= L.staleMs;
    const coversOk = s.covers > 0 || s.displays === 0;   // no display attached (monitor off): nothing to cover, not "covers lost"
    if (killing) {
      if (d.alive(killing.pid)) return m - killing.at > L.killWaitMs ? finish('kill-failed', true) : { done: false, why: 'killing' };
      const k = killing; killing = null;
      return relaunch(k.s, m, 'relaunching-hung');
    }
    if (pending) {
      if (s.pid !== pending.oldPid && d.alive(s.pid)) pending.seen = true;
      if (pending.seen && s.pid !== pending.oldPid && fresh && coversOk) { pending = null; bareSince = null; return { done: false, why: 'restored' }; }
      if (!pending.seen && m - pending.at > L.adoptMs) return finish('relaunch-failed', true);
      if (m - pending.at > L.restoreMs) return finish('restore-failed', true);
      return { done: false, why: 'waiting' };
    }
    if (coversOk) bareSince = null; else if (bareSince === null) bareSince = m;
    const dead = !d.alive(s.pid);
    const bare = bareSince !== null && m - bareSince > L.coverGraceMs;
    if (!dead && fresh && !bare) return { done: false, why: 'ok' };
    relaunches = relaunches.filter((x) => m - x < L.relaunchWindowMs);
    if (relaunches.length >= L.maxRelaunches) return finish('too-many-relaunches', true);
    if (dead) return relaunch(s, m, 'relaunching');
    // hung or bare: a live instance holds the single-instance lock, so kill it first and relaunch once it is gone
    try { d.kill(s.pid); } catch { /* gone */ }
    killing = { pid: s.pid, at: m, s };
    return { done: false, why: 'killing' };
  }
  return { tick };
}

/** The watchdog process body (away-watchdog-win.js --run <dir>). The relaunch target is fixed at start. */
function runWatchdog(dir, { exit = (c) => process.exit(c), intervalMs = 1000 } = {}) {
  const sf = path.join(dir, STATE); const df = path.join(dir, DOG); const hf = path.join(dir, HANDOFF);
  const s0 = readJson(sf);
  if (!s0 || s0.active !== true || typeof s0.nonce !== 'string') return exit(0);
  const exe = process.execPath;   // the same Agent Office.exe (running in node mode), never a path read later from disk
  const args = Array.isArray(s0.args) ? s0.args.filter((a) => typeof a === 'string') : [];
  writeJson(df, { pid: process.pid, nonce: s0.nonce });
  const dog = createWatchdog({
    nonce: s0.nonce, selfPid: process.pid, now: Date.now, mono: monoNow, alive: pidAlive,
    readState: () => readJson(sf), removeState: () => rm(sf), removeHandoff: () => rm(hf), writeHandoff: (h) => writeJson(hf, h),
    kill: (pid) => { if (!isOurProcess(pid)) return; execFile('taskkill', killArgs(pid), { windowsHide: true }, () => {}); },
    relaunch: () => { spawnDetached(exe, args, { env: appEnv() }); return true; },
    lock: () => { lockWorkstation(); },
  });
  const timer = setInterval(() => {
    let r; try { r = dog.tick(); } catch { return; }
    if (!r.done) return;
    clearInterval(timer);
    const mine = readJson(df);
    // Leave an exit marker (only while the app still expects this watchdog: a normal disable already removed dog.json),
    // so the app respawns quietly instead of treating the exit as a loss.
    if (r.why === 'disarmed' && mine && mine.pid === process.pid) writeJson(df, { pid: process.pid, nonce: s0.nonce, exit: 'disarmed' });
    else if (!mine || mine.pid === process.pid) rm(df);
    setTimeout(() => exit(0), 1500);   // let a LockWorkStation call finish
  }, intervalMs);
}

/** Image name of a live pid on Windows (tasklist), or null. */
function imageOf(pid, { run = (c, a) => execFileSync(c, a, { encoding: 'utf8', timeout: 3000, windowsHide: true }) } = {}) {
  try {
    const m = /^"([^"]+)","(\d+)"/m.exec(String(run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'])));
    return m && Number(m[2]) === pid ? m[1] : null;
  } catch { return null; }
}
/** A live pid that runs our own executable (a recycled pid of some other program does not count). */
function isOurProcess(pid, { alive = pidAlive, image = imageOf, exe = process.execPath, platform = process.platform } = {}) {
  if (!alive(pid)) return false;
  if (platform !== 'win32') return true;
  const img = image(pid);
  return !!img && img.toLowerCase() === path.win32.basename(exe).toLowerCase();
}

/**
 * App start (first instance only). While Away is armed (state active) and its watchdog is alive and really ours,
 * every start restores Away, with or without a handoff file (a manual relaunch right after End task included); the
 * state is adopted at once so the watchdog sees the app arrived. A live watchdog's files are never wiped. With no live
 * watchdog everything is stale: remove it all, so a normal restart never brings Away back.
 */
function takeHandoff(dir, { now = Date.now(), alive = (p) => isOurProcess(p), pid = process.pid } = {}) {
  const sf = path.join(dir, STATE); const hf = path.join(dir, HANDOFF); const df = path.join(dir, DOG);
  const s = readJson(sf); const dog = readJson(df);
  rm(hf);
  const dogLive = !!(dog && Number.isInteger(dog.pid) && alive(dog.pid));
  const armed = dogLive && !!(s && s.active === true && typeof s.nonce === 'string' && dog.nonce === s.nonce);
  if (!armed) { if (!dogLive) { rm(sf); rm(df); } return null; }
  try { writeJson(sf, { ...s, pid, beat: now, covers: 0 }); } catch { return null; }
  return { nonce: s.nonce };
}

/** Removes every watchdog file (the watchdog exits on its next tick). */
function disarm(dir) { for (const f of [STATE, HANDOFF, DOG]) rm(path.join(dir, f)); }

/** @type {{ suspend: (ms?: number) => void, stop: () => void } | null} */
let current = null;
/** Sign-out / shutdown: stand the watchdog down so it neither relaunches nor locks; re-armed if the session goes on. */
function sessionEnding(ms) { try { current?.suspend(ms); } catch { /* best effort */ } }

/**
 * App side: writes the state file, starts the detached watchdog (or adopts the running one after a handoff), beats
 * every second with the cover and display counts. Before the watchdog was ever seen it is respawned (3 per minute,
 * then lockNow); once seen, its disappearance while Away is armed locks at once (and a new one is started).
 * Returns { stop() } — stop is the authorized disable.
 */
function startWinWatchdog(o) {
  const { dir, exe, args = [], getCovers = () => 1, getDisplays = () => 1, adopt = null, lockNow = () => lockWorkstation(), spawnFn = spawn,
    now = Date.now, alive = pidAlive, intervalMs = 1000, pid = process.pid, execPath = process.execPath,
    script = path.join(__dirname, 'away-watchdog-win.js'), setIntervalFn = setInterval, clearIntervalFn = clearInterval,
    setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout } = o;
  fs.mkdirSync(dir, { recursive: true });
  const sf = path.join(dir, STATE); const df = path.join(dir, DOG);
  const nonce = adopt?.nonce || require('crypto').randomBytes(16).toString('hex');
  const beat = () => writeJson(sf, { active: true, pid, nonce, beat: now(), covers: getCovers(), displays: getDisplays(), exe, args });
  const launch = () => spawnDetached(execPath, [script, '--launch', dir], { spawnFn, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  beat();
  if (!adopt) launch();
  let seenAt = now();
  let seen = false;
  /** @type {number[]} */
  let respawns = [];
  let stopped = false; let paused = false;
  /** @type {number | null} */
  let lastLockAt = null;
  let timer = null; let resumeTimer = null;
  const check = () => {
    if (stopped || paused) return;
    try { beat(); } catch { /* next tick */ }
    const d = readJson(df);
    const t = now();
    const quit = !!d && d.nonce === nonce && d.exit === 'disarmed';   // it left on a state-read glitch, not killed
    if (d && d.nonce === nonce && !quit && alive(d.pid)) { seen = true; seenAt = t; return; }
    if (seen) {   // it was running and is gone while Away is armed: lock now (at most once per minute), then start a fresh one
      seen = false; seenAt = t;
      if (!quit && (lastLockAt === null || t - lastLockAt >= 60_000)) { lastLockAt = t; try { lockNow('watchdog-gone'); } catch { /* best effort */ } }
      try { launch(); } catch { /* retried next time */ }
      return;
    }
    if (t - seenAt < LIMITS.dogGraceMs) return;   // the launcher is still starting it
    respawns = respawns.filter((x) => t - x < 60_000);
    if (respawns.length >= 3) { stopped = true; clearIntervalFn(timer); try { lockNow('watchdog-gone'); } catch { /* best effort */ } return; }
    respawns.push(t); seenAt = t;
    try { launch(); } catch { /* retried next time */ }
  };
  timer = setIntervalFn(check, intervalMs); timer?.unref?.();
  const ctl = {
    file: sf, nonce, check,
    stop() {
      stopped = true; clearIntervalFn(timer); if (resumeTimer) clearTimeoutFn(resumeTimer);
      rm(sf); rm(path.join(dir, HANDOFF));
      const d = readJson(df); if (!d || d.nonce === nonce) rm(df);
      if (current === ctl) current = null;
    },
    /** Disarm the watchdog (it exits quietly); re-arm after ms unless stopped (a cancelled sign-out must not leave Away unguarded). */
    suspend(ms = 20_000) {
      if (stopped) return;
      paused = true; rm(sf); rm(path.join(dir, HANDOFF));
      if (resumeTimer) clearTimeoutFn(resumeTimer);
      resumeTimer = setTimeoutFn(() => {
        resumeTimer = null;
        if (stopped) return;
        paused = false; seen = false; seenAt = now();
        try { beat(); launch(); } catch { /* next check retries */ }
      }, ms);
      resumeTimer?.unref?.();
    },
  };
  current = ctl;
  return ctl;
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

module.exports = { LIMITS, imageOf, isOurProcess, killArgs, sessionEnding, BLOCKED_KEYS, STATE, DOG, HANDOFF, stateDir, appEnv, blockKeys, createWatchdog, disarm, hardenCover, lockWorkstation, pidAlive, runWatchdog, spawnDetached, startWinWatchdog, takeHandoff };
