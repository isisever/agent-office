'use strict';
// One project moves to one machine at a time: the guard works across devices, the lock belongs to the job that took
// it, the sender's own cancel has its own reason, and every reason the UI can show has a readable string.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Link } = require('../src/link.js');
const C = require('../src/link-core.js');
const { createSyncJobs } = require('../src/sync-jobs.js');

const safe = {
  isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b) => Buffer.from(String(b).slice(4), 'base64').toString(),
};

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-hoguard-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x\n'); git('add', '.'); git('commit', '-qm', 'init');
  const realSwarm = Link.prototype.ensureSwarm;
  const realOffer = Link.prototype.offerHandoff;
  let link = null;
  Link.prototype.ensureSwarm = function () { return null; };
  const realOn = Link.prototype.on;
  Link.prototype.on = function (...a) { link = link || this; return realOn.apply(this, a); };   // the host registers its listeners at start: that hands over the instance
  const realError = console.error;
  console.error = () => {};
  const offers = [];
  Link.prototype.offerHandoff = function (pub) { return new Promise((resolve) => offers.push({ pub, resolve })); };
  const locked = new Set();
  const calls = [];
  const syncJobs = createSyncJobs();
  const { setupLink } = require('../src/link-host.js');
  const host = setupLink({
    app: { getPath: () => dir, getVersion: () => '0.24.0' }, safeStorage: safe,
    ipcMain: { handle: () => {} }, send: () => {}, notify: () => {}, T: (k) => k,
    loginOf: () => 'in', reportsDir: path.join(dir, 'r'), projects: () => [], tabState: () => 'gone', type: () => {},
    syncJobs,
    handoff: {
      describe: (id) => (id === 'p1' ? { name: 'proj', dir: repo, engine: 'claude', busy: false, locked: locked.has(id), root: dir, sessionIds: [], memoryDir: null, factsFile: null, settings: {} } : null),
      lock: (id, on) => { calls.push(['lock', id, on]); if (on) locked.add(id); else locked.delete(id); },
      release: (id) => { calls.push(['release', id]); locked.delete(id); },
    },
  });
  host.devices();   // starts the link
  Link.prototype.on = realOn;
  for (const pub of ['pubA', 'pubB']) { link.devices.push({ pub, name: pub }); link.conns.set(pub, {}); }
  t.after(async () => { Link.prototype.ensureSwarm = realSwarm; Link.prototype.on = realOn; Link.prototype.offerHandoff = realOffer; console.error = realError; await host.destroy(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { host, offers, locked, calls, syncJobs };
}
const tick = () => new Promise((r) => setTimeout(r, 150));

test('a project cannot be sent to two devices at once; the first transfer keeps the lock', async (t) => {
  const w = world(t);
  const first = w.host.handOff('pubA', 'p1');
  await tick();
  assert.equal(w.offers.length, 1);
  assert.ok(w.locked.has('p1'));
  assert.deepEqual(await w.host.handOff('pubB', 'p1'), { ok: false, reason: 'already-running' });   // another device, same project
  assert.deepEqual(await w.host.handOff('pubA', 'p1'), { ok: false, reason: 'already-running' });
  assert.equal(w.offers.length, 1);
  assert.ok(w.locked.has('p1'), 'a refused start must not release the running transfer\'s lock');
  assert.equal(w.syncJobs.runningForProject('p1')?.machine, 'pubA');
  w.offers[0].resolve({ ok: false, reason: 'declined' });
  assert.equal((await first).reason, 'declined');
  assert.ok(!w.locked.has('p1'), 'the job that took the lock releases it when it fails');
  assert.equal(w.syncJobs.runningForProject('p1'), null);
  const again = w.host.handOff('pubB', 'p1');   // free again
  await tick();
  assert.equal(w.offers.length, 2);
  w.offers[1].resolve({ ok: true, applied: 'restored' });
  assert.equal((await again).ok, true);
});

test('a project whose lock is held elsewhere is refused and the lock is left alone', async (t) => {
  const w = world(t);
  w.locked.add('p1');
  assert.deepEqual(await w.host.handOff('pubA', 'p1'), { ok: false, reason: 'busy' });
  assert.ok(w.locked.has('p1'));
  assert.deepEqual(w.calls, []);
  assert.equal(w.offers.length, 0);
});

test('an unknown result keeps the project locked and is reported as unknown, not failed', async (t) => {
  const w = world(t);
  const p = w.host.handOff('pubA', 'p1');
  await tick();
  w.offers[0].resolve({ ok: false, unknown: true, reason: 'timeout', id: 'abc' });
  const r = await p;
  assert.equal(r.unknown, true);
  assert.ok(w.locked.has('p1'));
  const j = w.syncJobs.list().at(-1);
  assert.equal(j.phase, 'unknown');
  assert.equal(j.unknown, true);
});

test('Link.cancelHandoff: the sender\'s own cancel is cancelled-by-user; a receiver cancel stays cancelled', () => {
  const fin = [];
  const out = new Map([['o1', { done: false, stage: 'sending', finish: (r) => fin.push(r) }], ['o2', { done: false, stage: 'applying', finish: (r) => fin.push(r) }]]);
  const fake = { handoffsOut: out, handoffsIn: new Map() };
  assert.equal(Link.prototype.cancelHandoff.call(fake, 'o1'), true);
  assert.deepEqual(fin, [{ ok: false, reason: 'cancelled-by-user' }]);
  assert.equal(Link.prototype.cancelHandoff.call(fake, 'o2'), false);   // already being applied
  assert.equal(Link.prototype.cancelHandoff.call(fake, 'nope'), false);
  const answers = [];
  const drops = [];
  const inFake = { handoffsOut: new Map(), handoffsIn: new Map([['i1', { stage: 'asking' }], ['i2', { stage: 'receiving' }], ['i3', { stage: 'applying' }]]), answerHandoff: (...a) => { answers.push(a); return true; }, dropIn: (...a) => drops.push(a.slice(1)) };
  assert.equal(Link.prototype.cancelHandoff.call(inFake, 'i1'), true);
  assert.deepEqual(answers, [['i1', false, 'cancelled']]);
  assert.equal(Link.prototype.cancelHandoff.call(inFake, 'i2'), true);
  assert.deepEqual(drops, [['cancelled']]);
  assert.equal(Link.prototype.cancelHandoff.call(inFake, 'i3'), false);
});

test('reason mapping: every reason the UI can show has an en and tr string', () => {
  const codes = [...C.HANDOFF_REASONS, 'cancelled-by-user', 'already-running'];
  for (const lang of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', `${lang}.json`), 'utf8'));
    for (const c of codes) assert.ok(typeof j.main.handoffReason[c] === 'string' && j.main.handoffReason[c], `${lang}: main.handoffReason.${c}`);
    for (const k of ['unknown', 'unknownToast', 'cancelledToast', 'failedWith', 'failedToast']) assert.ok(j.sync[k], `${lang}: sync.${k}`);
    assert.ok(j.main.handoffUnknownNow, `${lang}: main.handoffUnknownNow`);
  }
});
