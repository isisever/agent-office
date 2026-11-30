// Away mode on Windows: node --test app/test/away-win.test.cjs  (spawn, relaunch, kill and lock are all mocked)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const AW = require('../src/away-win.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ao-awaywin-test-'));
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const noTimer = () => ({ unref() {} });

/** An app-side watchdog controller plus the watchdog core over the same dir; the clock and pids are fake. */
function rig({ appPid = 100, dogPid = 900 } = {}) {
  const dir = tmp();
  let t = 1_000_000;
  const alive = new Set([appPid, dogPid]);
  const spawns = []; const relaunches = []; const locks = []; const kills = [];
  let covers = 2;
  const ctl = AW.startWinWatchdog({ dir, exe: 'C:\\AO\\Agent Office.exe', args: [], pid: appPid, now: () => t, alive: (p) => alive.has(p),
    getCovers: () => covers, spawnFn: (...a) => { spawns.push(a); return { unref() {}, on() {} }; }, setIntervalFn: noTimer, clearIntervalFn: () => {}, lockNow: (w) => locks.push('app:' + w) });
  fs.writeFileSync(path.join(dir, AW.DOG), JSON.stringify({ pid: dogPid, nonce: ctl.nonce }));   // what the --run watchdog writes
  const sf = path.join(dir, AW.STATE); const hf = path.join(dir, AW.HANDOFF);
  let relaunchOk = true;
  const dog = AW.createWatchdog({ nonce: ctl.nonce, selfPid: dogPid, now: () => t, alive: (p) => alive.has(p),
    readState: () => read(sf), removeState: () => fs.rmSync(sf, { force: true }), removeHandoff: () => fs.rmSync(hf, { force: true }),
    writeHandoff: (h) => fs.writeFileSync(hf, JSON.stringify(h)), kill: (p) => { kills.push(p); alive.delete(p); },
    relaunch: (s) => { relaunches.push(s); return relaunchOk; }, lock: () => locks.push('dog') });
  return { dir, ctl, dog, alive, spawns, relaunches, locks, kills, sf, hf,
    advance: (ms) => { t += ms; }, now: () => t, setCovers: (n) => { covers = n; }, failRelaunch: () => { relaunchOk = false; } };
}

test('Windows: enable starts a detached, hidden watchdog launcher in node mode, outside the app tree', () => {
  const r = rig();
  assert.equal(r.spawns.length, 1);
  const [exe, args, opt] = r.spawns[0];
  assert.equal(exe, process.execPath);
  assert.match(args[0], /away-watchdog-win\.js$/); assert.equal(args[1], '--launch'); assert.equal(args[2], r.dir);
  assert.equal(opt.detached, true); assert.equal(opt.windowsHide, true); assert.equal(opt.stdio, 'ignore'); assert.equal(opt.env.ELECTRON_RUN_AS_NODE, '1');
  const s = read(r.sf);
  assert.equal(s.active, true); assert.equal(s.pid, 100); assert.equal(s.covers, 2); assert.equal(s.exe, 'C:\\AO\\Agent Office.exe');
  assert.equal(r.dog.tick().why, 'ok');
  assert.equal(AW.appEnv({ ELECTRON_RUN_AS_NODE: '1', X: 'y' }).ELECTRON_RUN_AS_NODE, undefined);   // the relaunched app is a real app
});

test('Windows: app killed -> watchdog relaunches -> new instance takes the handoff and Away is restored, no lock', () => {
  const r = rig();
  r.alive.delete(100);   // Task Manager -> End task
  assert.equal(r.dog.tick().why, 'relaunching');
  assert.equal(r.relaunches.length, 1); assert.equal(r.relaunches[0].exe, 'C:\\AO\\Agent Office.exe');
  assert.ok(read(r.hf));
  r.advance(2000);
  // the relaunched app (pid 200) starts: the fresh handoff from a live watchdog is honoured and adopted at once
  r.alive.add(200);
  const resume = AW.takeHandoff(r.dir, { now: r.now(), alive: (p) => r.alive.has(p), pid: 200 });
  assert.deepEqual(resume, { nonce: r.ctl.nonce });
  assert.equal(read(r.hf), null);   // consumed: never honoured twice
  assert.equal(r.dog.tick().why, 'waiting');   // seen, covers not up yet
  r.advance(9000);   // past adoptMs: still fine, the new pid arrived in time
  assert.equal(r.dog.tick().why, 'waiting');
  // Away restored in the new app: it adopts the running watchdog (no second spawn) and beats with covers
  const spawns = []; let covers = 1;
  const ctl2 = AW.startWinWatchdog({ dir: r.dir, exe: 'C:\\AO\\Agent Office.exe', pid: 200, adopt: resume, now: r.now, alive: (p) => r.alive.has(p),
    getCovers: () => covers, spawnFn: (...a) => { spawns.push(a); return {}; }, setIntervalFn: noTimer, clearIntervalFn: () => {} });
  assert.equal(spawns.length, 0); assert.equal(ctl2.nonce, r.ctl.nonce);
  assert.equal(r.dog.tick().why, 'restored');
  assert.equal(r.dog.tick().why, 'ok');
  assert.deepEqual(r.locks, []);
  covers = 0; ctl2.check();
});

test('Windows: relaunch that never arrives -> LockWorkStation after adoptMs; spawn failure locks at once', () => {
  const r = rig();
  r.alive.delete(100);
  assert.equal(r.dog.tick().why, 'relaunching');
  r.advance(AW.LIMITS.adoptMs - 1000);
  assert.equal(r.dog.tick().why, 'waiting');
  r.advance(2000);
  assert.deepEqual(r.dog.tick(), { done: true, why: 'relaunch-failed' });
  assert.deepEqual(r.locks, ['dog']);
  assert.equal(read(r.sf), null); assert.equal(read(r.hf), null);   // nothing left that could restore Away later

  const r2 = rig(); r2.failRelaunch(); r2.alive.delete(100);
  assert.deepEqual(r2.dog.tick(), { done: true, why: 'relaunch-failed' });
  assert.deepEqual(r2.locks, ['dog']);
});

test('Windows: hung app (stale beat) or vanished covers -> kill + relaunch; repeated kills lock', () => {
  const r = rig();
  r.advance(AW.LIMITS.staleMs + 1000);
  assert.equal(r.dog.tick().why, 'relaunching-hung'); assert.deepEqual(r.kills, [100]);

  const c = rig();
  c.setCovers(0); c.ctl.check();
  assert.equal(c.dog.tick().why, 'ok');   // grace while a cover respawns
  c.advance(AW.LIMITS.coverGraceMs + 500); c.ctl.check();
  assert.equal(c.dog.tick().why, 'relaunching-hung');

  const k = rig(); let pid = 100;
  for (let i = 0; i < AW.LIMITS.maxRelaunches; i++) {
    k.alive.delete(pid); assert.match(k.dog.tick().why, /relaunching/);
    pid += 100; k.alive.add(pid); k.advance(1000);
    fs.writeFileSync(k.sf, JSON.stringify({ ...read(k.sf), pid, beat: k.now(), covers: 1 }));
    assert.equal(k.dog.tick().why, 'restored');
  }
  k.alive.delete(pid);
  assert.deepEqual(k.dog.tick(), { done: true, why: 'too-many-relaunches' });
  assert.deepEqual(k.locks, ['dog']);
});

test('Windows: normal disable (PIN / phone) -> state removed, watchdog exits, never relaunches or locks', () => {
  const r = rig();
  assert.equal(r.dog.tick().why, 'ok');
  r.ctl.stop();
  assert.equal(read(r.sf), null); assert.equal(read(path.join(r.dir, AW.DOG)), null);
  r.alive.delete(100);   // the app quits normally afterwards
  assert.deepEqual(r.dog.tick(), { done: true, why: 'disarmed' });
  assert.deepEqual(r.relaunches, []); assert.deepEqual(r.locks, []);
  // a later activation's state (new nonce) never revives an old watchdog
  const old = AW.createWatchdog({ nonce: 'old', selfPid: 1, now: Date.now, alive: () => false, readState: () => ({ active: true, nonce: 'new', pid: 5, beat: 0, covers: 0 }),
    removeState: () => assert.fail('must not touch the new state'), removeHandoff: () => {}, writeHandoff: () => assert.fail(), kill: () => assert.fail(), relaunch: () => assert.fail(), lock: () => assert.fail() });
  assert.equal(old.tick().why, 'disarmed');
});

test('Windows: a stale, mismatched or orphaned handoff is ignored and wiped (a normal restart never restores Away)', () => {
  const cases = [
    { name: 'too old', age: AW.LIMITS.handoffMaxAgeMs + 1, dogAlive: true },
    { name: 'watchdog dead', age: 1000, dogAlive: false },
    { name: 'nonce mismatch', age: 1000, dogAlive: true, nonce: 'other' },
    { name: 'from the future', age: -5000, dogAlive: true },
  ];
  for (const c of cases) {
    const dir = tmp(); const now = 5_000_000;
    fs.writeFileSync(path.join(dir, AW.STATE), JSON.stringify({ active: true, nonce: 'n1', pid: 1, beat: now - 10_000, covers: 1 }));
    fs.writeFileSync(path.join(dir, AW.DOG), JSON.stringify({ pid: 77, nonce: 'n1' }));
    fs.writeFileSync(path.join(dir, AW.HANDOFF), JSON.stringify({ nonce: c.nonce || 'n1', at: now - c.age, dogPid: 77 }));
    assert.equal(AW.takeHandoff(dir, { now, alive: () => c.dogAlive, pid: 2 }), null, c.name);
    for (const f of [AW.STATE, AW.DOG, AW.HANDOFF]) assert.equal(fs.existsSync(path.join(dir, f)), false, `${c.name}: ${f} wiped`);
  }
  const empty = tmp();   // the everyday case: no files at all
  assert.equal(AW.takeHandoff(empty, { now: 1, alive: () => true }), null);
});

test('Windows: the app respawns a killed watchdog, then locks when it keeps dying', () => {
  const r = rig();
  r.alive.delete(900);   // the watchdog was ended in Task Manager
  r.ctl.check(); assert.equal(r.spawns.length, 1);   // inside the grace
  for (let i = 0; i < 3; i++) { r.advance(AW.LIMITS.dogGraceMs + 100); r.ctl.check(); }
  assert.equal(r.spawns.length, 4);
  r.advance(AW.LIMITS.dogGraceMs + 100); r.ctl.check();
  assert.deepEqual(r.locks, ['app:watchdog-gone']);
});

test('Windows: LockWorkStation command and shortcut blocking (reserved keys skipped, all released on off)', async () => {
  const calls = [];
  assert.equal(await AW.lockWorkstation({ run: (c, a, cb) => { calls.push([c, a]); cb(null); } }), true);
  assert.deepEqual(calls, [['rundll32.exe', ['user32.dll,LockWorkStation']]]);
  const reg = new Set();
  const gs = { register: (k) => { if (k === 'Alt+Tab') return false; reg.add(k); return true; }, isRegistered: (k) => reg.has(k), unregister: (k) => reg.delete(k) };
  const held = AW.blockKeys(gs, true);
  assert.ok(!held.includes('Alt+Tab')); assert.ok(held.includes('Super+D')); assert.equal(reg.size, held.length);
  AW.blockKeys(gs, false); assert.equal(reg.size, 0);
});

test('Windows: covers re-assert topmost + focus (e.g. back from Ctrl+Alt+Del) and stop once Away is off', () => {
  let active = true; let focused = null; const calls = []; let tick = null; let cleared = false;
  const win = Object.assign(new EventEmitter(), { webContents: new EventEmitter(), isDestroyed: () => false, isVisible: () => false,
    setSkipTaskbar: (v) => calls.push(['skip', v]), setAlwaysOnTop: (v, l) => calls.push(['top', l]), moveTop: () => calls.push(['moveTop']), show: () => calls.push(['show']), focus: () => calls.push(['focus']) });
  AW.hardenCover(win, { isActive: () => active, getFocused: () => focused, setIntervalFn: (fn) => { tick = fn; return {}; }, clearIntervalFn: () => { cleared = true; } });
  assert.deepEqual(calls.shift(), ['skip', true]);
  tick();   // focus is in Task Manager / the secure desktop came back: cover goes back on top and takes focus
  assert.deepEqual(calls.splice(0), [['top', 'screen-saver'], ['moveTop'], ['show'], ['focus']]);
  focused = win; tick();
  assert.ok(!calls.splice(0).some((c) => c[0] === 'focus'));   // another cover has focus: no fight
  let prevented = false; win.webContents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { alt: true, key: 'F4' });
  assert.equal(prevented, true);
  active = false; assert.equal(tick(), false); assert.equal(cleared, true);
});

test('Windows: the watchdog files are packed (src/**)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('src/**/*'));
  for (const f of ['src/away-win.js', 'src/away-watchdog-win.js']) assert.ok(fs.existsSync(path.join(__dirname, '..', f)));
});
