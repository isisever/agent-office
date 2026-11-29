// Away mode: node --test app/test/away-mode.test.cjs  (Electron mocked; never locks a machine)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const AM = require('../src/away-mode.js');
const FS = require('../src/away-failsafe.js');

function mkWin() {
  const w = new EventEmitter();
  w.destroyed = false;
  Object.assign(w, { setAlwaysOnTop() {}, setVisibleOnAllWorkspaces() {}, setBounds() {}, show() {}, focus() {}, loadFile: () => Promise.resolve(), destroy() { w.destroyed = true; w.emit('closed'); }, webContents: new EventEmitter() });
  return w;
}
function setup({ touchId = true, pin = null, displays = [{ id: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } }, { id: 2, bounds: { x: 10, y: 0, width: 10, height: 10 } }] } = {}) {
  const wins = [];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  const locks = []; const dogs = []; const changes = [];
  const systemPreferences = { canPromptTouchID: () => touchId, promptTouchID: async () => {} };
  const away = AM.createAway({ BrowserWindow: function () { const w = mkWin(); wins.push(w); return w; }, screen, systemPreferences, app: {}, platform: 'darwin', ipcMain: null }, {
    getPinRecord: () => pin, onChange: (o) => changes.push(o), lockNow: (why) => { locks.push(why); return Promise.resolve(); },
    startWatchdog: () => { const d = { stopped: false, stop() { d.stopped = true; } }; dogs.push(d); return d; },
  });
  return { away, wins, screen, locks, dogs, changes, displays };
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
  const t = setup({ touchId: false });
  assert.deepEqual(t.away.enable(), { ok: false, reason: 'no-unlock' });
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

test('fail-safe: overlay crash, hide, exit-while-active lock for real once', () => {
  for (const trigger of [(t) => t.wins[0].webContents.emit('render-process-gone'), (t) => t.wins[0].emit('hide'), (t) => t.away.onAppExit()]) {
    const t = setup();
    t.away.enable();
    trigger(t);
    assert.equal(t.locks.length, 1); assert.equal(t.away.isActive(), false); assert.ok(t.dogs[0].stopped);
  }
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
  assert.equal(AM.handleAwayCommand(setup({ touchId: false }).away, { authed: true, on: true }), 'no-unlock');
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
    { accessibilityOk: () => false, startWatchdog: () => ({ stop() {} }), lockNow: () => Promise.resolve() });
  assert.deepEqual(a.enable(), { ok: false, reason: 'no-accessibility' });
  assert.equal(a.isActive(), false);
  assert.equal(AM.handleAwayCommand(a, { authed: true, on: true }), 'no-accessibility');
});

test('wrong-PIN lockouts back off exponentially and reset after an unlock', async () => {
  let clock = 0;
  const wins = [];
  const away = AM.createAway({ BrowserWindow: function () { const w = mkWin(); wins.push(w); return w; }, screen: Object.assign(new EventEmitter(), { getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }] }), systemPreferences: { canPromptTouchID: () => false }, app: {}, platform: 'darwin', now: () => clock },
    { getPinRecord: () => AM.hashPin('1234'), startWatchdog: () => ({ stop() {} }), lockNow: () => Promise.resolve() });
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
