// Away mode fail-safe: a REAL macOS lock when the overlay disappears without an authorized unlock, and the detached
// watchdog that does it when the whole app dies. Commands are injected (exec/exists) so tests never lock a machine.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const CGSESSION = '/System/Library/CoreServices/Menu Extras/User.menu/Contents/Resources/CGSession';

/**
 * The ordered lock attempts for macOS: CGSession -suspend when present, else the Ctrl+Cmd+Q keystroke, and as the last
 * resort `pmset displaysleepnow` (only meaningful when macOS asks for a password right after the display sleeps; check
 * with `sysadminctl -screenLock status`). Only the fail-safe path ever uses these.
 */
function lockPlan(exists = fs.existsSync) {
  const plan = [];
  if (exists(CGSESSION)) plan.push([CGSESSION, ['-suspend']]);
  else plan.push(['osascript', ['-e', 'tell application "System Events" to keystroke "q" using {control down, command down}']]);
  plan.push(['pmset', ['displaysleepnow']]);
  return plan;
}

/** Runs the plan until one command exits cleanly. @param {{ platform?: string, run?: (cmd: string, args: string[], cb: (err: any) => void) => void, exists?: (p: string) => boolean }} [o] */
function realLock({ platform = process.platform, run = (c, a, cb) => execFile(c, a, { timeout: 5000 }, cb), exists } = /** @type {any} */ ({})) {
  if (platform !== 'darwin') return Promise.resolve(false);
  const plan = lockPlan(exists);
  return new Promise((resolve) => {
    const next = (i) => {
      if (i >= plan.length) return resolve(false);
      run(/** @type {string} */ (plan[i][0]), /** @type {string[]} */ (plan[i][1]), (err) => (err ? next(i + 1) : resolve(true)));
    };
    next(0);
  });
}

/**
 * Starts the detached watchdog: a private 0700 dir with a state file holding a nonce; the watchdog locks if `ppid`
 * dies while the file still exists and exits when the file is removed. Returns { stop() } (removes the file).
 */
function startWatchdog({ pid = process.pid, spawnFn = spawn, execPath = process.execPath, script = path.join(__dirname, 'away-watchdog.js'), baseDir = os.tmpdir(), crypto = require('crypto') } = {}) {
  const dir = fs.mkdtempSync(path.join(baseDir, 'ao-away-'));
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, 'state');
  fs.writeFileSync(file, JSON.stringify({ active: true, pid, nonce: crypto.randomBytes(16).toString('hex') }), { mode: 0o600 });
  const child = spawnFn(execPath, [script, String(pid), file], { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  child.unref?.();
  return {
    file,
    stop() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } },
  };
}

/** App start: Away never persists. Removing every leftover watchdog state dir makes any old watchdog exit without locking. */
function clearStale(baseDir = os.tmpdir()) {
  let n = 0;
  try { for (const e of fs.readdirSync(baseDir)) if (e.startsWith('ao-away-')) { fs.rmSync(path.join(baseDir, e), { recursive: true, force: true }); n++; } } catch { /* none */ }
  return n;
}

module.exports = { clearStale, lockPlan, realLock, startWatchdog, CGSESSION };
