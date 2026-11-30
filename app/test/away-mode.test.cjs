// Away mode: node --test app/test/away-mode.test.cjs  (Electron mocked; never locks a machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const AM = require('../src/away-mode.js');
const FS = require('../src/away-failsafe.js');

let autoLoad = true;   // the mock cover finishes loading at once (the first load arms the watchdog)
function mkWin() {
  const w = new EventEmitter();
  w.destroyed = false;
  Object.assign(w, { setAlwaysOnTop() {}, setVisibleOnAllWorkspaces() {}, setBounds() {}, show() {}, focus() {}, loadFile: () => { if (autoLoad) w.webContents.emit('did-finish-load'); return Promise.resolve(); }, destroy() { w.destroyed = true; w.emit('closed'); }, webContents: new EventEmitter() });
  return w;
}
function setup({ touchId = true, pin = 'scrypt$dummy', displays = [{ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } }, { id: 2, bounds: { x: 10, y: 0, width: 10, height: 10 } }] } = {}) {
  const wins = [];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  const locks = []; const dogs = []; const changes = [];
  const systemPreferences = { canPromptTouchID: () => touchId, promptTouchID: async () => {} };
  const anchors = [];
  const away = AM.createAway({ BrowserWindow: function (o) { const w = mkWin(); (o?.title === AM.KIOSK_ANCHOR_TITLE ? anchors : wins).push(w); return w; }, screen, systemPreferences, app: {}, platform: 'darwin', ipcMain: null }, {
    getPinRecord: () => pin, onChange: (o) => changes.push(o), lockNow: (why) => { locks.push(why); return Promise.resolve(); },
    startWatchdog: () => { const d = { stopped: false, stop() { d.stopped = true; } }; dogs.push(d); return d; },
  });
  return { away, wins, anchors, screen, locks, dogs, changes, displays };
}

test('enable covers every display, disable removes them and stops the watchdog', () => {
  const t = setup();
  assert.deepEqual(t.away.enable(), { ok: true, on: true });
  assert.equal(t.wins.length, 2); assert.equal(t.away.coverCount(), 2); assert.ok(t.away.isActive());
  assert.equal(t.dogs.length, 1);
  assert.deepEqual(t.away.disable(), { ok: true, on: false });
  assert.equal(t.away.coverCount(), 0); assert.ok(t.wins.every((w) => w.destroyed)); assert.ok(t.dogs[0].stopped);
  assert.deepEqual(t.locks, []);   // an authorized disable never locks
  assert.deepEqual(t.changes, [true, false]);
});

test('a display added while active gets covered', () => {
  const t = setup();
  t.away.enable();
  t.displays.push({ id: 3, bounds: { x: 20, y: 0, width: 10, height: 10 } });
  t.screen.emit('display-added');
  assert.equal(t.away.coverCount(), 3);
});

test('enable is refused without Touch ID or a PIN', () => {
  const t = setup({ touchId: false, pin: null });
  assert.deepEqual(t.away.enable(), { ok: false, reason: 'no-pin' });
  assert.equal(t.away.isActive(), false);
});

test('PIN hash: salted, verifiable, never plaintext', () => {
  const a = AM.hashPin('123456'); const b = AM.hashPin('123456');
  assert.notEqual(a, b); assert.ok(!a.includes('123456'));
  assert.ok(AM.verifyPin('123456', a)); assert.ok(!AM.verifyPin('123457', a));
  assert.ok(!AM.verifyPin('123456', 'garbage')); assert.ok(!AM.verifyPin('12', a));
  assert.throws(() => AM.hashPin('1'));
});

test('PIN unlock: wrong PIN stays locked, 5 misses pause, right PIN unlocks', async () => {
  const rec = AM.hashPin('4321');
  const t = setup({ touchId: false, pin: rec });
  t.away.enable();
  for (let i = 0; i < 4; i++) assert.equal((await t.away.tryUnlock('0000')).reason, 'wrong-pin');
  assert.equal((await t.away.tryUnlock('0000')).reason, 'paused');
  assert.equal((await t.away.tryUnlock('4321')).reason, 'paused');
  assert.ok(t.away.isActive());
});
test('PIN unlock succeeds', async () => {
  const t = setup({ touchId: false, pin: AM.hashPin('4321') });
  t.away.enable();
  assert.deepEqual(await t.away.tryUnlock('4321'), { ok: true });
  assert.equal(t.away.isActive(), false); assert.deepEqual(t.locks, []);
});
test('Touch ID unlock', async () => {
  const t = setup();
  t.away.enable();
  assert.deepEqual(await t.away.tryUnlock(''), { ok: true });
  assert.equal(t.away.isActive(), false);
});

test('quit is blocked while active, allowed after', () => {
  const t = setup();
  let prevented = 0; const ev = { preventDefault: () => prevented++ };
  assert.equal(t.away.blockQuit(ev), false);
  t.away.enable();
  assert.equal(t.away.blockQuit(ev), true); assert.equal(prevented, 1);
  t.away.disable();
  assert.equal(t.away.blockQuit(ev), false);
});

test('fail-safe: exit-while-active locks for real once', () => {
  const t = setup();
  t.away.enable();
  t.away.onAppExit(); t.away.onAppExit();
  assert.equal(t.locks.length, 1); assert.equal(t.away.isActive(), false); assert.ok(t.dogs[0].stopped);
});
test('fail-safe: a failing re-cover locks', () => {
  const t = setup();
  t.away.enable();
  t.screen.getAllDisplays = () => { throw new Error('boom'); };
  t.screen.emit('display-metrics-changed');
  assert.equal(t.locks.length, 1);
});

test('phone command auth gating', () => {
  const t = setup();
  assert.equal(AM.handleAwayCommand(t.away, { authed: false, on: true }), 'not-allowed');
  assert.equal(AM.handleAwayCommand(t.away, { authed: undefined, on: true }), 'not-allowed');
  assert.equal(t.away.isActive(), false);
  assert.equal(AM.handleAwayCommand(t.away, { authed: true, on: 'yes' }), 'failed');
  assert.equal(AM.handleAwayCommand(t.away, { authed: true, on: true }), 'ok'); assert.ok(t.away.isActive());
  assert.equal(AM.handleAwayCommand(t.away, { authed: false, on: false }), 'not-allowed'); assert.ok(t.away.isActive());
  assert.equal(AM.handleAwayCommand(t.away, { authed: true, on: false }), 'ok'); assert.equal(t.away.isActive(), false);
  assert.equal(AM.handleAwayCommand(setup({ touchId: false, pin: null }).away, { authed: true, on: true }), 'no-pin');
});

test('real lock plan is mocked: CGSession, else osascript, then pmset', async () => {
  assert.deepEqual(FS.lockPlan(() => true)[0], [FS.CGSESSION, ['-suspend']]);
  assert.equal(FS.lockPlan(() => false)[0][0], 'osascript');
  const ran = [];
  assert.equal(await FS.realLock({ platform: 'darwin', exists: () => false, run: (c, a, cb) => { ran.push(c); cb(c === 'osascript' ? new Error('x') : null); } }), true);
  assert.deepEqual(ran, ['osascript', 'pmset']);
  assert.equal(await FS.realLock({ platform: 'linux', run: () => assert.fail('must not run') }), false);
});

test('watchdog start writes a private state file and stop removes it (spawn mocked)', () => {
  const fs = require('fs'); const os = require('os');
  let args;
  const w = FS.startWatchdog({ spawnFn: (...a) => { args = a; return { unref() {} }; }, baseDir: os.tmpdir() });
  assert.ok(fs.existsSync(w.file)); assert.equal(fs.statSync(require('path').dirname(w.file)).mode & 0o777, 0o700);
  assert.equal(args[1][2], w.file); assert.equal(args[2].detached, true);
  w.stop();
  assert.ok(!fs.existsSync(w.file));
});

test('display-removed destroys that cover without tripping the fail-safe', () => {
  const t = setup();
  t.away.enable();
  t.displays.pop();
  t.screen.emit('display-removed');
  assert.equal(t.away.coverCount(), 1); assert.ok(t.wins[1].destroyed);
  assert.deepEqual(t.locks, []); assert.ok(t.away.isActive());
});

test('away:set off from the renderer is refused while active; on works', () => {
  const t = setup();
  assert.deepEqual(AM.rendererSet(t.away, false), { ok: true, on: false });
  assert.deepEqual(AM.rendererSet(t.away, true), { ok: true, on: true });
  assert.deepEqual(AM.rendererSet(t.away, false), { ok: false, reason: 'not-allowed' });
  assert.ok(t.away.isActive()); assert.deepEqual(t.locks, []);
});

test('enable is refused without Accessibility (mockable check) and the phone gets no-accessibility', () => {
  const a = AM.createAway({ BrowserWindow: function () { return mkWin(); }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [] }), systemPreferences: { canPromptTouchID: () => true }, app: {}, platform: 'darwin' },
    { accessibilityOk: () => false, getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }), lockNow: () => Promise.resolve() });
  assert.deepEqual(a.enable(), { ok: false, reason: 'no-accessibility' });
  assert.equal(a.isActive(), false);
  assert.equal(AM.handleAwayCommand(a, { authed: true, on: true }), 'no-accessibility');
});

test('wrong-PIN lockouts back off exponentially and reset after an unlock', async () => {
  let clock = 0;
  const wins = [];
  const away = AM.createAway({ BrowserWindow: function () { const w = mkWin(); wins.push(w); return w; }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }] }), systemPreferences: { canPromptTouchID: () => false }, app: {}, platform: 'darwin', now: () => clock },
    { getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }), lockNow: () => Promise.resolve() });
  away.enable();
  const burst = async () => { let r; for (let i = 0; i < AM.MAX_FAILS; i++) r = await away.tryUnlock('0000'); return r; };
  assert.equal((await burst()).retryMs, AM.PAUSE_MS);
  clock += AM.PAUSE_MS;
  assert.equal((await burst()).retryMs, AM.PAUSE_MS * 2);
  clock += AM.PAUSE_MS * 2 - 1;
  assert.equal((await away.tryUnlock('1234')).reason, 'paused');
  clock += 1;
  assert.equal((await burst()).retryMs, AM.PAUSE_MS * 4);
  assert.equal(AM.pauseFor(50), 3_600_000);
});

const live = (t) => t.wins.filter((w) => !w.destroyed);
test('renderer gone respawns the cover (3 per minute); the 4th crash destroys all covers, then locks once', () => {
  const t = setup();
  t.away.enable();
  for (let i = 0; i < 3; i++) { live(t)[0].webContents.emit('render-process-gone'); assert.equal(t.locks.length, 0); assert.ok(t.away.isActive()); assert.equal(t.away.coverCount(), 2); }
  live(t)[0].webContents.emit('render-process-gone');
  assert.ok(t.wins.every((w) => w.destroyed)); assert.equal(t.away.coverCount(), 0);
  assert.equal(t.away.isActive(), false); assert.deepEqual(t.changes, [true, false]); assert.equal(t.locks.length, 1); assert.ok(t.dogs[0].stopped);
});

test('an unexpected close of a cover respawns it, no lock', () => {
  const t = setup();
  t.away.enable();
  live(t)[0].emit('closed');
  assert.equal(t.away.coverCount(), 2); assert.deepEqual(t.locks, []);
});

test('failSafe destroys covers before it locks', () => {
  const wins = []; let destroyedAtLock = null;
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }] });
  const away = AM.createAway({ BrowserWindow: function () { const w = mkWin(); wins.push(w); return w; }, screen, systemPreferences: { canPromptTouchID: () => true }, app: {}, platform: 'darwin' },
    { lockNow: () => { destroyedAtLock = wins.every((w) => w.destroyed); return Promise.resolve(); }, getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }) });
  away.enable(); away.failSafe('x');
  assert.equal(destroyedAtLock, true);
});

test('hide, minimize, blur never trip the fail-safe; the cover is shown again', () => {
  const t = setup();
  t.away.enable();
  let shown = 0; t.wins[0].show = () => { shown++; }; t.wins[0].showInactive = () => { shown++; };
  for (const ev of ['hide', 'minimize', 'blur', 'lock-screen', 'unlock-screen']) t.wins[0].emit(ev);
  assert.equal(t.locks.length, 0); assert.ok(t.away.isActive()); assert.equal(t.away.coverCount(), 2); assert.equal(shown, 3);   // hide, minimize and blur each bring the cover back
});

test('expected destroys (disable, display removed) never lock', () => {
  const t = setup();
  t.away.enable();
  t.displays.pop(); t.screen.emit('display-removed');
  t.away.disable();
  assert.deepEqual(t.locks, []);
});

test('phone off clears diverged state: covers left while inactive are destroyed and false is pushed', () => {
  const t = setup();
  t.away.enable();
  t.away.failSafe('crash');             // state off, but pretend a stray cover survived
  const stray = mkWin(); t.wins.push(stray);
  assert.equal(AM.handleAwayCommand(t.away, { authed: true, on: false }), 'ok');
  assert.equal(t.away.isActive(), false); assert.equal(t.changes.at(-1), false);
});

function touchSetup(promptTouchID, extra = {}) {
  const calls = []; const wins = [];
  const BW = function () { const w = mkWin(); w.setKiosk = (v) => calls.push(['kiosk', v]); w.setAlwaysOnTop = (v, l) => calls.push(['top', v, l]); wins.push(w); return w; };
  BW.getFocusedWindow = () => BW.focused || null;
  const away = AM.createAway({ BrowserWindow: BW, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }, { id: 2, bounds: { x: 1, y: 0, width: 1, height: 1 } }] }), systemPreferences: { canPromptTouchID: () => true, promptTouchID }, app: {}, platform: 'darwin' }, { getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }), ...extra });
  away.enable(); calls.length = 0;
  return { away, calls, wins, BW };
}

test('Touch ID prompt drops the covers to floating (kiosk stays) and restores screen-saver when cancelled', async () => {
  let seen = null; let t;
  t = touchSetup(async () => { seen = t.calls.slice(); throw new Error('cancel'); });
  const r = await t.away.tryUnlock('');
  assert.equal(r.ok, false);
  assert.deepEqual(seen, [['top', true, 'floating'], ['top', true, 'floating']]);
  assert.ok(!t.calls.some((c) => c[0] === 'kiosk'));
  assert.deepEqual(t.calls.at(-1), ['top', true, 'screen-saver']);
  assert.ok(t.away.isActive());
});

test('a second unlock prompt while one is open is ignored', async () => {
  let release; let prompts = 0;
  const t = touchSetup(() => { prompts++; return new Promise((res) => { release = res; }); });
  const first = t.away.tryUnlock('');
  const second = await t.away.tryUnlock('');
  assert.equal(second.ok, false); assert.equal(second.reason, 'busy'); assert.equal(prompts, 1);
  release(); assert.equal((await first).ok, true);
  assert.equal(t.away.isActive(), false);
});

test('covers return to screen-saver after the prompt timeout even if the prompt hangs', async () => {
  const t = touchSetup(() => new Promise(() => {}), { promptTimeoutMs: 20 });
  t.away.tryUnlock('');
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(t.calls.at(-1), ['top', true, 'screen-saver']);
  t.away.disable();
});

function flakySetup(failures) {
  let left = 0; let attempts = 0; const locks = []; const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } }];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  const away = AM.createAway({ BrowserWindow: function () { attempts++; if (left > 0) { left--; throw new Error('no window'); } return mkWin(); }, screen, systemPreferences: { canPromptTouchID: () => false }, app: {}, platform: 'darwin' },
    { getPinRecord: () => 'scrypt$dummy', lockNow: (why) => { locks.push(why); return Promise.resolve(); }, startWatchdog: () => ({ stop() {} }) });
  away.enable();
  left = failures; attempts = 0;
  displays.push({ id: 9, bounds: { x: 10, y: 0, width: 10, height: 10 } });
  screen.emit('display-added');
  return { away, locks, attempts: () => attempts };
}

test('a cover that cannot be created after a display change is retried within the respawn budget, no lock', () => {
  const t = flakySetup(1);
  assert.equal(t.locks.length, 0); assert.ok(t.away.isActive()); assert.equal(t.away.coverCount(), 2);
});

test('the real lock happens only after the respawn budget is exhausted', () => {
  const t = flakySetup(100);
  assert.equal(t.attempts(), 4);   // the first try plus three budgeted respawns
  assert.deepEqual(t.locks, ['recover-failed']); assert.equal(t.away.isActive(), false);
});

test('disabling with leftover covers pushes the off state once', () => {
  const t = setup();
  t.away.enable(); t.away.failSafe('crash');
  const stray = mkWin(); t.wins.push(stray);
  t.changes.length = 0;
  t.away.disable();
  assert.equal(t.changes.filter((c) => c === false).length, 1);
});

test('blur is ignored while a prompt is open and when focus moved to another cover', async () => {
  let release;
  const t = touchSetup(() => new Promise((res) => { release = res; }));
  let shown = 0; t.wins[0].show = () => { shown++; }; t.wins[0].showInactive = () => { shown++; };
  t.away.tryUnlock('');
  t.wins[0].emit('blur'); assert.equal(shown, 0);   // prompt open
  release(); await new Promise((r) => setImmediate(r));
});

test('blur to another cover does not refocus; blur elsewhere does', () => {
  const t = touchSetup(async () => {});
  let shown = 0; t.wins[0].show = () => { shown++; }; t.wins[0].showInactive = () => { shown++; };
  t.BW.focused = t.wins[1]; t.wins[0].emit('blur'); assert.equal(shown, 0);
  t.BW.focused = null; t.wins[0].emit('blur'); assert.equal(shown, 1);
});

test('a Touch ID result from an older session is ignored', async () => {
  let release;
  const t = touchSetup(() => new Promise((res) => { release = res; }));
  const p = t.away.tryUnlock('');
  t.away.disable(); t.away.enable();   // new session
  release();
  assert.equal((await p).ok, false);
  assert.ok(t.away.isActive());
});

test('a hung prompt timeout resets the busy flag', async () => {
  let n = 0;
  const t = touchSetup(() => { n++; return new Promise(() => {}); }, { promptTimeoutMs: 20 });
  t.away.tryUnlock('');
  assert.equal((await t.away.tryUnlock('')).reason, 'busy');
  await new Promise((r) => setTimeout(r, 60));
  t.away.tryUnlock('');
  assert.equal(n, 2);
  t.away.disable();
});

test('emergency hotkey registers while active, unregisters when off, and prompts unlock', async () => {
  const reg = new Map(); const unreg = [];
  const gs = { register: (k, f) => reg.set(k, f), unregister: (k) => unreg.push(k) };
  let prompts = 0;
  const away = AM.createAway({ BrowserWindow: function () { return mkWin(); }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }] }), systemPreferences: { canPromptTouchID: () => true, promptTouchID: async () => { prompts++; } }, app: {}, platform: 'darwin', globalShortcut: gs }, { getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }) });
  away.enable();
  assert.ok(reg.has(AM.ESCAPE_KEY));
  await reg.get(AM.ESCAPE_KEY)();
  await new Promise((r) => setImmediate(r));
  assert.equal(prompts, 1); assert.equal(away.isActive(), false); assert.ok(unreg.includes(AM.ESCAPE_KEY));
});

test('clearStale removes leftover watchdog state dirs at app start', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-base-'));
  fs.mkdirSync(path.join(base, 'ao-away-abc')); fs.mkdirSync(path.join(base, 'other'));
  assert.equal(FS.clearStale(base), 1);
  assert.deepEqual(fs.readdirSync(base), ['other']);
  fs.rmSync(base, { recursive: true, force: true });
});

test('a cover that never loads aborts the activation: covers destroyed, state off, never a real lock, no watchdog armed', () => {
  for (const ev of ['did-fail-load', 'preload-error']) {
    autoLoad = false;
    try {
      const t = setup();
      t.away.enable();
      assert.equal(t.dogs.length, 0);   // watchdog not armed before the first heartbeat
      t.wins[1].webContents.emit(ev);
      assert.deepEqual(t.locks, []); assert.equal(t.away.isActive(), false); assert.equal(t.away.coverCount(), 0);
      assert.ok(t.wins.every((w) => w.destroyed)); assert.deepEqual(t.changes, [true, false]); assert.equal(t.dogs.length, 0);
    } finally { autoLoad = true; }
  }
});

test('the watchdog arms on the first cover heartbeat and is disarmed by a normal disable', () => {
  autoLoad = false;
  try {
    const t = setup();
    t.away.enable(); assert.equal(t.dogs.length, 0);
    t.wins[0].webContents.emit('did-finish-load'); t.wins[1].webContents.emit('did-finish-load');
    assert.equal(t.dogs.length, 1);
    t.away.disable(); assert.ok(t.dogs[0].stopped); assert.deepEqual(t.locks, []);
  } finally { autoLoad = true; }
});

test('enable fails with reason failed (no lock) when a cover cannot even be created', () => {
  const locks = [];
  const away = AM.createAway({ BrowserWindow: function () { throw new Error('boom'); }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }] }), systemPreferences: { canPromptTouchID: () => true }, app: {}, platform: 'darwin' }, { lockNow: (w) => { locks.push(w); return Promise.resolve(); }, getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }) });
  assert.deepEqual(away.enable(), { ok: false, reason: 'failed' });
  assert.equal(away.isActive(), false); assert.deepEqual(locks, []);
});

test('powerSaveBlocker holds display and app sleep off while Away is on and releases on disable and failSafe', () => {
  for (const end of [(a) => a.disable(), (a) => a.failSafe('x')]) {
    const started = []; const stopped = []; let id = 10;
    const away = AM.createAway({ BrowserWindow: function () { return mkWin(); }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }] }), systemPreferences: { canPromptTouchID: () => true }, app: {}, platform: 'darwin', powerSaveBlocker: { start: (k) => { started.push(k); return ++id; }, stop: (i) => stopped.push(i) } }, { lockNow: () => Promise.resolve(), getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }) });
    away.enable();
    assert.deepEqual(started, ['prevent-display-sleep', 'prevent-app-suspension']);
    end(away);
    assert.deepEqual(stopped, [11, 12]);
  }
});

test('packaging: every file away-mode loads is covered by the electron-builder files globs and exists', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const files = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build.files;
  const toRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*') + '$');
  const included = (f) => { let ok = false; for (const g of files) { const neg = g.startsWith('!'); if (toRe(neg ? g.slice(1) : g).test(f)) ok = !neg; } return ok; };
  const src = fs.readFileSync(path.join(root, 'src/away-mode.js'), 'utf8') + fs.readFileSync(path.join(root, 'src/away-failsafe.js'), 'utf8');
  const needed = new Set(['src/away-mode.js', 'src/away-failsafe.js', 'src/away-watchdog.js', 'src/away-preload.js', 'src/away.html']);
  for (const m of src.matchAll(/'(?:\.\/)?(away[\w-]*\.(?:js|html))'/g)) needed.add('src/' + m[1]);
  for (const f of needed) { assert.ok(fs.existsSync(path.join(root, f)), `${f} exists`); assert.ok(included(f), `${f} is packed`); }
});

test('enable refuses without a PIN, even with Touch ID; the phone command maps it to no-pin', () => {
  const t = setup({ touchId: true, pin: null });
  assert.deepEqual(t.away.enable(), { ok: false, reason: 'no-pin' });
  assert.equal(AM.handleAwayCommand(t.away, { authed: true, on: true }), 'no-pin');
  assert.equal(t.away.isActive(), false); assert.equal(t.wins.length, 0);
  const ok = setup({ touchId: false, pin: 'scrypt$x' });
  assert.equal(ok.away.enable().ok, true);
});

test('the wire accepts no-pin as an ack reason and Settings disables Turn on now until a PIN is saved', () => {
  const fs = require('fs'); const path = require('path');
  assert.ok(require('../src/link-wire.js').CTL_ACK_REASONS?.includes('no-pin') || /'no-pin'/.test(fs.readFileSync(path.join(__dirname, '../src/link-wire.js'), 'utf8')));
  const ui = fs.readFileSync(path.join(__dirname, '../renderer/away-ui.js'), 'utf8');
  assert.match(ui, /const can = st\.pin;/); assert.match(ui, /away\.needPin/);
  for (const l of ['en', 'tr']) assert.ok(JSON.parse(fs.readFileSync(path.join(__dirname, `../locales/${l}.json`), 'utf8')).away.needPin);
});

// Presentation state of the fake app: kiosk saves the current options and restores them on exit (Electron's model).
function stackSetup({ platform = 'darwin', promptTouchID = async () => {}, opts: extra = {} } = {}) {
  const log = []; const wins = []; const opts = []; const anchors = [];
  const pres = { mode: 'normal' };   // 'normal' or 'kiosk'
  let clock = 0;
  const BW = function (o) {
    const w = mkWin(); w.id = wins.length + anchors.length + 1;
    if (o?.title === AM.KIOSK_ANCHOR_TITLE) anchors.push(w); else { opts.push(o); wins.push(w); }
    let saved = null;
    w.setAlwaysOnTop = (...a) => log.push([w.id, 'top', ...a]);
    w.setVisibleOnAllWorkspaces = (...a) => log.push([w.id, 'spaces', ...a]);
    w.setFullScreenable = (v) => log.push([w.id, 'fullscreenable', v]);
    w.setFullScreen = (v) => log.push([w.id, 'fullscreen', v]);
    w.setKiosk = (v) => {
      if (w.destroyed) throw new Error('Object has been destroyed');
      log.push([w.id, 'kiosk', v]);
      if (v && saved === null) { saved = pres.mode; pres.mode = 'kiosk'; } else if (!v && saved !== null) { pres.mode = saved; saved = null; }
    };
    w.moveTop = () => log.push([w.id, 'moveTop']);
    w.focus = () => { BW.focused = w; log.push([w.id, 'focus']); };
    return w;
  };
  BW.getFocusedWindow = () => BW.focused || null;
  const dock = { shown: 0, visible: false, isVisible() { return dock.visible; }, show() { dock.shown++; return Promise.resolve(); } };
  const app = Object.assign(new EventEmitter(), { dock, focus: (o) => log.push([0, 'app-focus', o]) });
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } }, { id: 2, bounds: { x: 10, y: 0, width: 10, height: 10 } }] });
  const away = AM.createAway({ BrowserWindow: BW, screen, app, platform, now: () => clock, systemPreferences: { canPromptTouchID: () => true, promptTouchID } },
    { getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }), lockNow: () => Promise.resolve(), ...extra });
  const steals = () => log.filter((c) => c[1] === 'app-focus').length;
  return { away, log, wins, opts, anchors, app, BW, pres, dock, steals, tick: (ms, mt) => { clock += ms; mt.tick(ms); } };
}

test('macOS covers: no native fullscreen or kiosk Space, screen-saver level, all Spaces without the process-type flip', () => {
  const t = stackSetup();
  t.away.enable();
  for (const o of t.opts) {
    assert.equal(o.kiosk, false); assert.equal(o.fullscreenable, false); assert.equal(o.fullscreen, false);
    assert.equal(o.roundedCorners, false); assert.equal(o.enableLargerThanScreen, true); assert.equal(o.frame, false);
  }
  for (const w of t.wins) {
    assert.ok(t.log.some((c) => c[0] === w.id && c[1] === 'top' && c[2] === true && c[3] === 'screen-saver' && c[4] === 1));
    assert.ok(t.log.some((c) => c[0] === w.id && c[1] === 'spaces' && c[2] === true && c[3].visibleOnFullScreen === true && c[3].skipTransformProcessType === true));
    assert.ok(t.log.some((c) => c[0] === w.id && c[1] === 'fullscreenable' && c[2] === false));
  }
  assert.ok(!t.log.some((c) => c[1] === 'fullscreen' && c[2] === true));
  assert.equal(t.anchors.length, 1); assert.equal(t.pres.mode, 'kiosk');
  assert.deepEqual(t.log.filter((c) => c[1] === 'kiosk'), [[t.anchors[0].id, 'kiosk', true]]);   // only the hidden anchor, never a cover
  assert.ok(t.log.some((c) => c[1] === 'app-focus' && c[2].steal === true));      // the app is made active, so the options apply
  assert.ok(t.wins.includes(t.BW.focused));                                      // a cover has keyboard focus
  t.away.disable();
  assert.deepEqual(t.log.filter((c) => c[1] === 'kiosk'), [[t.anchors[0].id, 'kiosk', true], [t.anchors[0].id, 'kiosk', false]]);
  assert.equal(t.pres.mode, 'normal'); assert.ok(t.anchors[0].destroyed); assert.equal(t.dock.shown, 1);
});

test('other platforms keep the kiosk window', () => {
  const t = stackSetup({ platform: 'win32' });
  t.away.enable();
  assert.ok(t.opts.every((o) => o.kiosk === true && o.fullscreenable === true));
  assert.equal(t.anchors.length, 0);
  t.away.disable();
  assert.equal(t.dock.shown, 0);
});

test('a dying cover never moves the kiosk options; cover close then disable leaves the Mac in its normal state', () => {
  const t = stackSetup();
  t.away.enable();
  t.wins[0].destroy();   // genuine death of a cover (formerly the kiosk owner): respawned within budget
  t.app.emit('did-resign-active'); t.wins.at(-1).emit('ready-to-show');
  assert.deepEqual(t.log.filter((c) => c[1] === 'kiosk').map((c) => c[0]), [t.anchors[0].id]);   // nobody else took the options
  assert.doesNotThrow(() => t.away.disable());   // setKiosk on a destroyed window throws in the fake
  assert.equal(t.pres.mode, 'normal'); assert.equal(t.dock.shown, 1);
  for (const w of t.wins) assert.ok(w.destroyed);
});

test('the kiosk anchor cannot be closed while Away is on; if it dies anyway, nothing takes the options over', () => {
  const t = stackSetup();
  t.away.enable();
  let prevented = false; t.anchors[0].emit('close', { preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
  t.anchors[0].destroy();
  t.app.emit('did-resign-active'); t.wins[1].emit('ready-to-show');
  assert.equal(t.anchors.length, 1); assert.equal(t.log.filter((c) => c[1] === 'kiosk' && c[2] === true).length, 1);
  assert.doesNotThrow(() => t.away.disable());
  assert.equal(t.dock.shown, 1);   // the Dock icon is restored explicitly on every macOS disable
  t.away.enable(); assert.equal(t.anchors.length, 2); t.away.disable();   // the next Away gets a fresh anchor
});

test('another app becoming active re-raises the covers at once and steals the keyboard only after the grace period', (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const t = stackSetup({ opts: { settleMs: [], graceMs: 1500 } });
  t.away.enable();
  t.BW.focused = null; t.log.length = 0;
  t.app.emit('did-resign-active');
  for (const w of t.wins) assert.ok(t.log.some((x) => x[0] === w.id && x[1] === 'top' && x[3] === 'screen-saver' && x[4] === 1));
  assert.equal(t.steals(), 0);
  t.tick(1000, c.mock.timers); t.app.emit('did-resign-active');   // still busy: the grace restarts
  t.tick(1000, c.mock.timers); assert.equal(t.steals(), 0);
  t.tick(600, c.mock.timers);
  assert.equal(t.steals(), 1); assert.ok(t.log.some((x) => x[1] === 'app-focus' && x[2].steal === true));
  assert.equal(t.log.filter((x) => x[1] === 'focus').length, 1);   // one cover only: no multi-display focus fight
  assert.ok(t.log.some((x) => x[1] === 'moveTop'));
  // The user (or a cover) brought the app back first: no steal.
  t.log.length = 0; t.app.emit('did-resign-active'); t.app.emit('did-become-active'); t.tick(5000, c.mock.timers);
  assert.equal(t.steals(), 0);
  t.away.disable();
  t.log.length = 0; t.app.emit('did-resign-active'); t.tick(5000, c.mock.timers);
  assert.deepEqual(t.log, []);   // listeners gone after Away
  assert.equal(t.app.listenerCount('did-resign-active'), 0); assert.equal(t.app.listenerCount('did-become-active'), 0);
});

test('focus steals are capped at 5 per 10 s, then back off 10 s', (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const t = stackSetup({ opts: { settleMs: [], graceMs: 1500 } });
  t.away.enable(); t.log.length = 0;
  for (let i = 0; i < 6; i++) { t.app.emit('did-resign-active'); t.tick(1500, c.mock.timers); }   // 9 s of another app fighting back
  assert.equal(t.steals(), 5);
  t.tick(9000, c.mock.timers); assert.equal(t.steals(), 5);   // backing off
  t.tick(1500, c.mock.timers); assert.equal(t.steals(), 6);   // after the back-off the covers take the keyboard again
  t.away.disable();
});

test('blur to another app raises at once and refocuses after the grace period', (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const t = stackSetup({ opts: { settleMs: [], graceMs: 1500 } });
  t.away.enable(); t.BW.focused = null; t.log.length = 0;
  t.wins[0].emit('blur');
  assert.ok(t.log.some((x) => x[1] === 'top')); assert.equal(t.steals(), 0);
  t.tick(1500, c.mock.timers); assert.equal(t.steals(), 1);
  t.away.disable();
});

test('resign-active and blur do not fight the Touch ID prompt; cancel goes back to screen-saver and refocuses', async () => {
  let release; let t;
  t = stackSetup({ promptTouchID: () => new Promise((res, rej) => { release = rej; }) });
  t.away.enable();
  const p = t.away.tryUnlock('');
  t.log.length = 0;
  t.app.emit('did-resign-active'); t.wins[0].emit('blur');
  assert.ok(!t.log.some((c) => c[1] === 'app-focus' || c[1] === 'focus' || (c[1] === 'top' && c[3] === 'screen-saver')));
  release(new Error('cancel')); await p;
  const tops = t.log.filter((c) => c[1] === 'top');
  assert.deepEqual(tops.at(-1).slice(2), [true, 'screen-saver', 1]);
  assert.ok(t.log.some((c) => c[1] === 'app-focus') && t.log.some((c) => c[1] === 'focus'));
  t.away.disable();
});

test('Touch ID prompt timeout re-raises the covers but does not steal focus from a prompt that may still be up', (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const t = stackSetup({ promptTouchID: () => new Promise(() => {}), opts: { settleMs: [], promptTimeoutMs: 1000 } });
  t.away.enable();
  t.away.tryUnlock('');
  t.log.length = 0;
  t.tick(1000, c.mock.timers);
  const tops = t.log.filter((x) => x[1] === 'top');
  assert.equal(tops.length, t.wins.length); assert.deepEqual(tops.at(-1).slice(2), [true, 'screen-saver', 1]);
  assert.ok(!t.log.some((x) => x[1] === 'app-focus' || x[1] === 'focus'));
  t.away.disable();
});

test('a cover pushed into native fullscreen is pulled back out', () => {
  const t = stackSetup();
  t.away.enable(); t.log.length = 0;
  t.wins[1].emit('enter-full-screen');
  assert.deepEqual(t.log, [[t.wins[1].id, 'fullscreen', false]]);
  t.away.disable();
});

test('first enable: ready-to-show arriving after enable() returned, with the app inactive, still raises, activates and focuses', (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const t = stackSetup({ opts: { settleMs: [0, 300] } });
  t.away.enable();
  t.tick(400, c.mock.timers);                 // the enable-time settle re-asserts are spent
  t.BW.focused = null; t.log.length = 0;      // another app is frontmost: nothing focused yet
  t.wins[0].emit('ready-to-show');            // late first show
  t.wins[0].emit('show');
  const afterShow = t.log.slice();
  const id = t.wins[0].id;
  assert.ok(afterShow.some((x) => x[0] === id && x[1] === 'top' && x[3] === 'screen-saver' && x[4] === 1));
  assert.ok(afterShow.some((x) => x[0] === id && x[1] === 'spaces' && x[3].skipTransformProcessType === true));
  assert.ok(afterShow.some((x) => x[1] === 'app-focus' && x[2].steal === true));
  assert.ok(afterShow.some((x) => x[0] === id && x[1] === 'moveTop'));
  const i = afterShow.findIndex((x) => x[1] === 'app-focus');
  assert.ok(afterShow.findIndex((x, k) => k > i && x[1] === 'focus') > i);   // the app is activated before a cover takes focus
  t.BW.focused = null; t.log.length = 0;
  t.tick(0, c.mock.timers); t.tick(300, c.mock.timers);   // next-tick and ~300 ms re-asserts after the late show
  assert.ok(t.steals() >= 2); assert.ok(t.log.some((x) => x[1] === 'focus'));
  t.away.disable(); t.log.length = 0;
  t.tick(1000, c.mock.timers);
  assert.deepEqual(t.log.filter((x) => x[1] === 'app-focus' || x[1] === 'focus'), []);   // timers cleared on disable
});

test('onCover lets the platform harden every cover it creates (Windows: src/away-win.js)', () => {
  const seen = [];
  const away = AM.createAway({ BrowserWindow: function () { return mkWin(); }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }, { id: 2, bounds: { x: 1, y: 0, width: 1, height: 1 } }] }), systemPreferences: {}, app: {}, platform: 'win32' },
    { getPinRecord: () => 'scrypt$dummy', startWatchdog: () => ({ stop() {} }), lockNow: () => Promise.resolve(), onCover: (w) => { seen.push(w); throw new Error('hardening failure is not fatal'); } });
  assert.equal(away.enable().ok, true);
  assert.equal(seen.length, 2); assert.equal(away.coverCount(), 2);
  away.disable();
});

test('raiseAll never calls show() on visible covers (show activates the app on macOS and would bypass the grace and the cap)', (c) => {
  c.mock.timers.enable({ apis: ['setTimeout'] });
  const t = stackSetup({ opts: { settleMs: [], graceMs: 1500 } });
  t.away.enable();
  let shows = 0; let inactive = 0;
  for (const w of t.wins) {
    w.isVisible = () => true;
    w.show = () => { shows++; t.app.emit('did-become-active'); };   // a real show() activates the app, which cancels the grace timer
    w.showInactive = () => { inactive++; };
  }
  t.BW.focused = null; t.log.length = 0;
  t.app.emit('did-resign-active'); t.wins[0].emit('blur');
  assert.equal(shows, 0); assert.equal(inactive, 0);
  t.tick(1600, c.mock.timers);
  assert.equal(t.steals(), 1);   // the graced steal still happens: nothing cancelled the timer
  // A hidden cover is shown without activation.
  t.wins[0].isVisible = () => false; shows = 0;
  t.app.emit('did-resign-active');
  assert.equal(inactive, 1); assert.equal(shows, 0);
});

test('disable shows the Dock only when it is hidden', () => {
  const t = stackSetup({ opts: { settleMs: [] } });
  t.away.enable(); t.dock.visible = true; t.away.disable();
  assert.equal(t.dock.shown, 0);
  const u = stackSetup({ opts: { settleMs: [] } });
  u.away.enable(); u.dock.visible = false; u.away.disable();
  assert.equal(u.dock.shown, 1);
});

test('a lost kiosk anchor is logged as a warning on disable', () => {
  const lines = [];
  const t = stackSetup({ opts: { settleMs: [], log: (m) => lines.push(m) } });
  t.away.enable();
  t.anchors[0].emit('closed');
  t.away.disable();
  assert.equal(lines.length, 1); assert.match(lines[0], /kiosk anchor was lost/);
});
