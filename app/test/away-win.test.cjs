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
function rig({ appPid = 100, dogPid = 900, asyncKill = false } = {}) {
  const dir = tmp();
  let t = 1_000_000;
  const alive = new Set([appPid, dogPid]);
  const spawns = []; const relaunches = []; const locks = []; const kills = [];
  let covers = 2; let displays = 1; const timers = {};
  const ctl = AW.startWinWatchdog({ dir, exe: 'C:\\AO\\Agent Office.exe', args: [], pid: appPid, now: () => t, alive: (p) => alive.has(p),
    getCovers: () => covers, getDisplays: () => displays, setTimeoutFn: (fn) => { timers.resume = fn; return { unref() {} }; }, clearTimeoutFn: () => {}, spawnFn: (...a) => { spawns.push(a); return { unref() {}, on() {} }; }, setIntervalFn: noTimer, clearIntervalFn: () => {}, lockNow: (w) => locks.push('app:' + w) });
  fs.writeFileSync(path.join(dir, AW.DOG), JSON.stringify({ pid: dogPid, nonce: ctl.nonce }));   // what the --run watchdog writes
  const sf = path.join(dir, AW.STATE); const hf = path.join(dir, AW.HANDOFF);
  let relaunchOk = true;
  const dog = AW.createWatchdog({ nonce: ctl.nonce, selfPid: dogPid, now: () => t, alive: (p) => alive.has(p),
    readState: () => read(sf), removeState: () => fs.rmSync(sf, { force: true }), removeHandoff: () => fs.rmSync(hf, { force: true }),
    writeHandoff: (h) => fs.writeFileSync(hf, JSON.stringify(h)), kill: (p) => { kills.push(p); if (!asyncKill) alive.delete(p); },
    relaunch: (s) => { relaunches.push(s); return relaunchOk; }, lock: () => locks.push('dog') });
  return { dir, ctl, dog, alive, spawns, relaunches, locks, kills, sf, hf,
    timers, advance: (ms) => { t += ms; }, now: () => t, setCovers: (n) => { covers = n; }, setDisplays: (n) => { displays = n; }, failRelaunch: () => { relaunchOk = false; } };
}

/** Real time passes in 1 s ticks (one big jump would read as sleep). Stops early when done or `until` matches. */
function walk(r, ms, until = /^$/, beat = false) {
  let last = null;
  for (let i = 0; i < ms; i += 1000) { r.advance(1000); if (beat) r.ctl.check(); last = r.dog.tick(); if (last.done || until.test(last.why)) break; }
  return last;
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
  assert.equal(walk(r, 9000).why, 'waiting');   // past adoptMs: still fine, the new pid arrived in time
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
  assert.equal(walk(r, AW.LIMITS.adoptMs - 1000).why, 'waiting');
  assert.deepEqual(walk(r, 3000), { done: true, why: 'relaunch-failed' });
  assert.deepEqual(r.locks, ['dog']);
  assert.equal(read(r.sf), null); assert.equal(read(r.hf), null);   // nothing left that could restore Away later

  const r2 = rig(); r2.failRelaunch(); r2.alive.delete(100);
  assert.deepEqual(r2.dog.tick(), { done: true, why: 'relaunch-failed' });
  assert.deepEqual(r2.locks, ['dog']);
});

test('Windows: hung app (stale beat) or vanished covers -> kill + relaunch; repeated kills lock', () => {
  const r = rig();
  assert.equal(walk(r, AW.LIMITS.staleMs + 2000, /killing/).why, 'killing'); assert.deepEqual(r.kills, [100]);
  assert.equal(r.dog.tick().why, 'relaunching-hung');

  const c = rig();
  c.setCovers(0); c.ctl.check();
  assert.equal(c.dog.tick().why, 'ok');   // grace while a cover respawns
  assert.equal(walk(c, AW.LIMITS.coverGraceMs + 2000, /killing/, true).why, 'killing');
  assert.equal(c.dog.tick().why, 'relaunching-hung');
  // no display attached (monitor powered off): zero covers is not "covers lost", the app is never killed
  const n = rig(); n.setCovers(0); n.setDisplays(0);
  assert.equal(walk(n, AW.LIMITS.coverGraceMs + 4000, /kill|relaunch/, true).why, 'ok'); assert.deepEqual(n.kills, []);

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
  assert.equal(r.dog.tick().why, 'state-missing'); assert.equal(r.dog.tick().why, 'state-missing');   // 3 missing reads in a row
  assert.deepEqual(r.dog.tick(), { done: true, why: 'disarmed' });
  assert.deepEqual(r.relaunches, []); assert.deepEqual(r.locks, []);
  // a later activation's state (new nonce) never revives an old watchdog
  const old = AW.createWatchdog({ nonce: 'old', selfPid: 1, now: Date.now, alive: () => false, readState: () => ({ active: true, nonce: 'new', pid: 5, beat: 0, covers: 0 }),
    removeState: () => assert.fail('must not touch the new state'), removeHandoff: () => {}, writeHandoff: () => assert.fail(), kill: () => assert.fail(), relaunch: () => assert.fail(), lock: () => assert.fail() });
  assert.equal(old.tick().why, 'disarmed');
});

test('Windows: no live watchdog -> stale files wiped; a live watchdog is never wiped (a normal restart never restores Away)', () => {
  const now = 5_000_000;
  const setup = (dogNonce) => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, AW.STATE), JSON.stringify({ active: true, nonce: 'n1', pid: 1, beat: now - 10_000, covers: 1 }));
    fs.writeFileSync(path.join(dir, AW.DOG), JSON.stringify({ pid: 77, nonce: dogNonce }));
    fs.writeFileSync(path.join(dir, AW.HANDOFF), JSON.stringify({ nonce: 'n1', at: now - 1000, dogPid: 77 }));
    return dir;
  };
  const dead = setup('n1');   // fresh handoff, but its watchdog is gone (or the pid now belongs to another program)
  assert.equal(AW.takeHandoff(dead, { now, alive: () => false, pid: 2 }), null);
  for (const f of [AW.STATE, AW.DOG, AW.HANDOFF]) assert.equal(fs.existsSync(path.join(dead, f)), false, `${f} wiped`);
  const other = setup('n0');  // a live watchdog of another activation: not armed here, but its files stay
  assert.equal(AW.takeHandoff(other, { now, alive: () => true, pid: 2 }), null);
  assert.ok(fs.existsSync(path.join(other, AW.STATE)) && fs.existsSync(path.join(other, AW.DOG)));
  const empty = tmp();   // the everyday case: no files at all
  assert.equal(AW.takeHandoff(empty, { now: 1, alive: () => true }), null);
  // the dog pid must run our own executable, not just be alive
  const exe = 'C:\\AO\\Agent Office.exe';
  assert.equal(AW.isOurProcess(77, { alive: () => true, image: () => 'notepad.exe', exe, platform: 'win32' }), false);
  assert.equal(AW.isOurProcess(77, { alive: () => true, image: () => 'Agent Office.exe', exe, platform: 'win32' }), true);
  assert.equal(AW.isOurProcess(77, { alive: () => false, image: () => 'Agent Office.exe', exe, platform: 'win32' }), false);
  assert.equal(AW.imageOf(77, { run: () => '"Agent Office.exe","77","Console","1","90,000 K"\r\n' }), 'Agent Office.exe');
  assert.equal(AW.imageOf(77, { run: () => 'INFO: No tasks are running which match the specified criteria.' }), null);
});

test('Windows: End task then a manual relaunch (no handoff) restores Away instead of disarming the watchdog', () => {
  const r = rig();
  r.alive.delete(100);   // End task; the user starts Agent Office by hand before the watchdog's next tick
  r.alive.add(300);
  assert.deepEqual(AW.takeHandoff(r.dir, { now: r.now(), alive: (p) => r.alive.has(p), pid: 300 }), { nonce: r.ctl.nonce });
  assert.equal(read(r.sf).active, true);
  assert.equal(r.dog.tick().why, 'ok');   // the watchdog keeps guarding the new instance
  assert.deepEqual(r.relaunches, []); assert.deepEqual(r.locks, []);
});

test('Windows: hung app is killed (main pid only, no /T) and the relaunch waits until it is really gone', () => {
  assert.deepEqual(AW.killArgs(100), ['/PID', '100', '/F']); assert.ok(!AW.killArgs(100).includes('/T'));
  const r = rig({ asyncKill: true });
  assert.equal(walk(r, AW.LIMITS.staleMs + 2000, /killing/).why, 'killing');
  assert.equal(walk(r, 3000).why, 'killing'); assert.deepEqual(r.relaunches, []);   // taskkill still running
  r.alive.delete(100);
  assert.equal(r.dog.tick().why, 'relaunching-hung'); assert.equal(r.relaunches.length, 1);
  const s = rig({ asyncKill: true });   // a pid that never dies: lock rather than relaunch into the single-instance lock
  walk(s, AW.LIMITS.staleMs + 2000, /killing/);
  assert.deepEqual(walk(s, AW.LIMITS.killWaitMs + 2000), { done: true, why: 'kill-failed' });
  assert.deepEqual(s.relaunches, []); assert.deepEqual(s.locks, ['dog']);
});

test('Windows: sleep or a wall-clock jump never kills the app (re-sync instead)', () => {
  const r = rig();
  assert.equal(r.dog.tick().why, 'ok');
  r.advance(2 * 3600_000);   // woke from a 2 h sleep: the last beat looks ancient
  assert.equal(r.dog.tick().why, 'resync');
  assert.equal(walk(r, 3000, /^$/, true).why, 'ok');
  r.advance(-3600_000);   // clock set back an hour
  assert.equal(r.dog.tick().why, 'resync');
  assert.equal(walk(r, 2000, /^$/, true).why, 'ok');
  assert.deepEqual(r.kills, []); assert.deepEqual(r.relaunches, []); assert.deepEqual(r.locks, []);
});

test('Windows: sign-out / shutdown stands the watchdog down (no relaunch, no lock), re-armed if the session goes on', () => {
  const r = rig();
  AW.sessionEnding();
  assert.equal(read(r.sf), null);
  r.ctl.check(); assert.equal(read(r.sf), null);   // paused: no beat recreates the state
  r.alive.delete(100);
  assert.equal(r.dog.tick().why, 'state-missing'); assert.equal(r.dog.tick().why, 'state-missing');   // 3 missing reads in a row
  assert.deepEqual(r.dog.tick(), { done: true, why: 'disarmed' });
  assert.deepEqual(r.relaunches, []); assert.deepEqual(r.locks, []);
  r.alive.add(100); r.timers.resume();   // the sign-out was cancelled: guard again with a fresh watchdog
  assert.equal(read(r.sf).active, true); assert.equal(r.spawns.length, 2);
});

test('Windows: a watchdog that was running and disappears locks at once (no grace) and is restarted', () => {
  const r = rig();
  r.ctl.check();   // seen alive
  r.alive.delete(900);
  r.ctl.check();
  assert.deepEqual(r.locks, ['app:watchdog-gone']); assert.equal(r.spawns.length, 2);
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

test('Windows: the watchdog disarms only after 3 consecutive missing state reads', () => {
  const states = [null, null, { active: true, nonce: 'n', pid: 5, beat: 1, covers: 2, displays: 1 }, null, null, null];
  let i = 0;
  const dog = AW.createWatchdog({ nonce: 'n', selfPid: 1, now: () => 1000 * (i + 1), alive: () => true, readState: () => states[i++],
    removeState() {}, removeHandoff() {}, writeHandoff() {}, kill() {}, relaunch: () => true, lock() {} });
  assert.equal(dog.tick().done, false); assert.equal(dog.tick().done, false);
  assert.equal(dog.tick().done, false);   // a good read resets the count
  assert.equal(dog.tick().done, false); assert.equal(dog.tick().done, false);
  const last = dog.tick(); assert.equal(last.done, true); assert.equal(last.why, 'disarmed');
});

test('Windows: a watchdog that left on a disarmed marker is respawned quietly; a real loss locks at most once per minute', () => {
  const r = rig();
  r.ctl.check();   // sees the live watchdog
  fs.writeFileSync(path.join(r.dir, AW.DOG), JSON.stringify({ pid: 900, nonce: r.ctl.nonce, exit: 'disarmed' }));
  r.advance(1000); r.ctl.check();
  assert.deepEqual(r.locks, []); assert.equal(r.spawns.length, 2);
  // killed twice within a minute: the first loss locks, the second only respawns
  const lockCalls = [];
  const r2 = rig();
  const c2 = AW.startWinWatchdog({ dir: r2.dir, exe: 'x.exe', pid: 100, now: r2.now, alive: (p) => r2.alive.has(p), lockNow: (w) => lockCalls.push(w),
    spawnFn: () => ({ unref() {}, on() {} }), setIntervalFn: () => ({ unref() {} }), clearIntervalFn() {}, adopt: { nonce: r2.ctl.nonce } });
  for (let k = 0; k < 2; k++) {
    fs.writeFileSync(path.join(r2.dir, AW.DOG), JSON.stringify({ pid: 900, nonce: c2.nonce })); r2.alive.add(900); c2.check();
    r2.alive.delete(900); r2.advance(1000); c2.check();
  }
  assert.equal(lockCalls.length, 1);
  fs.writeFileSync(path.join(r2.dir, AW.DOG), JSON.stringify({ pid: 900, nonce: c2.nonce })); r2.alive.add(900); c2.check();
  r2.alive.delete(900); r2.advance(61_000); c2.check();
  assert.equal(lockCalls.length, 2);
});
