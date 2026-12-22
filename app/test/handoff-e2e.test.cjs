// End-to-end handoff (cap ho2): a real sender host and a real receiver host (setupLink of link-host.js, only Electron
// and the UI mocked) paired over a local hyperdht testnet, moving a git project plus its session pack through the wire.
// Temp dirs only. The big cases (>300 MB bundle, >100 MB pack) are skipped when AO_SKIP_BIG_E2E=1 (CI with tight disk).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const H = require('../src/handoff.js');

const SKIP_BIG = process.env.AO_SKIP_BIG_E2E === '1' ? 'AO_SKIP_BIG_E2E=1' : false;
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const until = (fn, ms = 30000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => { const v = fn(); if (v) return resolve(v); if (Date.now() - t0 > ms) return reject(new Error('timeout')); setTimeout(tick, 50); };
  tick();
});
const sid = () => crypto.randomUUID();

/** Writes `total` bytes of incompressible data in 8 MB pieces (never held in memory at once). */
function randomFile(file, total) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  for (let left = total; left > 0; left -= 8 << 20) fs.writeSync(fd, crypto.randomBytes(Math.min(left, 8 << 20)));
  fs.closeSync(fd);
}
/** A transcript-like file of exactly `total` bytes: valid UTF-8 JSONL lines of incompressible base64 (a real session is text, and text files go through the path rewrite). */
function jsonlFile(file, total) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  const lineLen = 65536; // bytes per line including the newline
  for (let left = total; left > 0;) {
    const n = Math.min(left, lineLen);
    const body = crypto.randomBytes(Math.ceil(n * 3 / 4)).toString('base64').slice(0, Math.max(0, n - 1));
    fs.writeSync(fd, `${body.padEnd(n - 1, 'A')}\n`);
    left -= n;
  }
  fs.closeSync(fd);
}
function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

/** A bare origin plus a clone with 1 pushed commit, 2 unpushed commits, an uncommitted edit and an untracked file. */
function remoteRepo(tmp) {
  const origin = path.join(tmp, 'origin.git');
  const work = path.join(tmp, 'sender-work');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, work);
  fs.writeFileSync(path.join(work, 'a.txt'), 'base\n');
  fs.mkdirSync(path.join(work, 'src'));
  fs.writeFileSync(path.join(work, 'src', 'b.txt'), 'b0\n');
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'base'); git(work, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(work, 'a.txt'), 'base\nunpushed 1\n'); git(work, 'commit', '-qam', 'unpushed 1');
  fs.writeFileSync(path.join(work, 'c.txt'), 'c\n'); git(work, 'add', '-A'); git(work, 'commit', '-qm', 'unpushed 2');
  fs.writeFileSync(path.join(work, 'src', 'b.txt'), 'b0\nuncommitted\n');
  fs.writeFileSync(path.join(work, 'untracked.txt'), 'only here\n');
  return { origin, work };
}

/** Two paired hosts. Only Electron-bound pieces are mocked (safeStorage, ipc, notifications, the project registry). */
async function pair(t, { senderDir, senderRoot, receiverRoot, sessionIds = [], receiverFolder }) {
  const createTestnet = require('hyperdht/testnet');
  const testnet = await createTestnet(3);
  const hsPath = require.resolve('hyperswarm');
  const RealSwarm = require('hyperswarm');
  const saved = require.cache[hsPath].exports;
  require.cache[hsPath].exports = class extends RealSwarm { constructor(o) { super({ ...o, bootstrap: testnet.bootstrap }); } };
  const { setupLink } = require('../src/link-host.js');
  const hosts = [];
  const mk = (name, root, handoff) => {
    const dir = fs.mkdtempSync(path.join(path.dirname(root), `ud-${name}-`));
    const handlers = {};
    const notes = [];
    const host = setupLink({
      app: { getPath: () => dir, getVersion: () => '9.9.9' },
      safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain', encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
      ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, send: () => {}, notify: (...a) => { notes.push(a); }, T: (k) => k, loginOf: () => 'in',
      reportsDir: path.join(dir, 'r'), projects: () => [], tabState: () => 'gone', confirmPair: async () => true, handoff,
    });
    hosts.push(host);
    host.devices();   // starts the link
    return { host, handlers, notes, link: host.link(), dir };
  };
  const adopted = [];
  const picks = [];
  const sender = mk('sender', senderRoot, {
    describe: (id) => (id === 'p1' ? { id, name: 'proj', dir: senderDir, engine: 'claude', busy: false, locked: false, root: senderRoot, sessionIds, memoryDir: null, factsFile: null, settings: {} } : null),
    lock() {}, release() {}, confirmPush: async () => { throw new Error('v2 must never ask to push'); },
  });
  const receiver = mk('receiver', receiverRoot, {
    target: () => ({ root: receiverRoot, memoryDir: null, factsFile: null, accountId: 'acc' }),
    adopt: (x) => { adopted.push(x); }, pickFolder: async () => { picks.push(1); return receiverFolder; }, lock() {}, release() {},
  });
  t.after(async () => {
    for (const h of hosts) await h.destroy();
    await testnet.destroy();
    require.cache[hsPath].exports = saved;
  });
  const { code } = await receiver.link.invite();
  await sender.link.join(code);
  await until(() => sender.link.conns.has(receiver.link.pub) && receiver.link.conns.has(sender.link.pub));
  receiver.link.setAllowHandoff(sender.link.pub, true);
  await until(() => sender.link.peers.get(receiver.link.pub)?.caps);
  return { sender, receiver, adopted, picks, receiverPub: receiver.link.pub };
}

/** Runs one handoff and answers the offer on the receiver. */
async function run(ctx, projectId = 'p1') {
  const { sender, receiver } = ctx;
  const p = sender.host.handOff(receiver.link.pub, projectId);
  const id = await until(() => [...receiver.link.handoffsIn.keys()][0], 120000).catch(() => null);
  if (id) await receiver.handlers['link:handoffAnswer'](null, id, true);
  return p;
}

// the receiver is a second machine: never auto-pick the sender's own folder (same repo on this machine)
const realDefault = H.defaultTarget;
test.before(() => { H.defaultTarget = () => null; });
test.after(() => { H.defaultTarget = realDefault; });

test('a) remote case: delta bundle, identical HEAD and tree on the receiver, nothing pushed to origin', { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-e2e-a-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const { origin, work } = remoteRepo(tmp);
  const originRefs = git(origin, 'for-each-ref');
  const senderHead = git(work, 'rev-parse', 'HEAD');
  const senderStatus = git(work, 'status', '--porcelain');
  const folder = path.join(tmp, 'receiver-work');
  fs.mkdirSync(path.join(tmp, 'sroot'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'rroot'), { recursive: true });
  const ctx = await pair(t, { senderDir: work, senderRoot: path.join(tmp, 'sroot'), receiverRoot: path.join(tmp, 'rroot'), receiverFolder: folder });
  const r = await run(ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  const offered = fs.readFileSync(path.join(ctx.sender.dir, 'link', 'handoff.log'), 'utf8');
  assert.match(offered, /offered:delta/);
  assert.equal(git(folder, 'rev-parse', 'HEAD'), senderHead);
  assert.equal(git(folder, 'status', '--porcelain'), senderStatus);
  for (const f of ['a.txt', 'c.txt', 'src/b.txt', 'untracked.txt']) assert.equal(fs.readFileSync(path.join(folder, f), 'utf8'), fs.readFileSync(path.join(work, f), 'utf8'), f);
  assert.equal(git(origin, 'for-each-ref'), originRefs, 'nothing was pushed to origin');
  assert.equal(ctx.adopted.length, 1);
});

test('b) no remote: a >300 MB bundle streams fully with bounded memory', { timeout: 280000, skip: SKIP_BIG }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-e2e-b-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const work = path.join(tmp, 'big');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  for (let i = 0; i < 20; i++) randomFile(path.join(work, 'data', `r${i}.bin`), 16 << 20);   // 320 MB, incompressible
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'big');
  fs.writeFileSync(path.join(work, 'note.txt'), 'wip\n');
  const senderHead = git(work, 'rev-parse', 'HEAD');
  const folder = path.join(tmp, 'receiver-big');
  fs.mkdirSync(path.join(tmp, 'sroot')); fs.mkdirSync(path.join(tmp, 'rroot'));
  const ctx = await pair(t, { senderDir: work, senderRoot: path.join(tmp, 'sroot'), receiverRoot: path.join(tmp, 'rroot'), receiverFolder: folder });
  if (global.gc) global.gc();
  const base = process.memoryUsage().rss;
  let peak = base;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 100);
  let r;
  try { r = await run(ctx); } finally { clearInterval(timer); }
  assert.equal(r.ok, true, JSON.stringify(r));
  const growthMb = (peak - base) / 1048576;
  console.log(`# bundle transfer RSS growth ${growthMb.toFixed(0)} MB`);
  assert.ok(growthMb < 300, `RSS grew ${growthMb} MB`);
  assert.equal(git(folder, 'rev-parse', 'HEAD'), senderHead);
  assert.equal(fs.readFileSync(path.join(folder, 'note.txt'), 'utf8'), 'wip\n');
  for (const i of [0, 19]) assert.equal(sha(path.join(folder, 'data', `r${i}.bin`)), sha(path.join(work, 'data', `r${i}.bin`)));
});

/** A small repo whose handed-off project carries a session of `bytes` random bytes. */
function sessionFixture(tmp, bytes) {
  const work = path.join(tmp, 'proj');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'a.txt'), 'a\n'); git(work, 'add', '-A'); git(work, 'commit', '-qm', 'one');
  const sroot = path.join(tmp, 'sroot'); const rroot = path.join(tmp, 'rroot');
  const id = sid();
  const file = path.join(sroot, 'projects', H.slugOf(work), `${id}.jsonl`);
  jsonlFile(file, bytes);
  fs.mkdirSync(rroot);
  return { work, sroot, rroot, id, file };
}

test('c) a >100 MB session pack transfers and lands byte-identical', { timeout: 200000, skip: SKIP_BIG }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-e2e-c-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const f = sessionFixture(tmp, 120 << 20);
  const folder = path.join(tmp, 'receiver-proj');
  const ctx = await pair(t, { senderDir: f.work, senderRoot: f.sroot, receiverRoot: f.rroot, sessionIds: [f.id], receiverFolder: folder });
  const r = await run(ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  const got = path.join(f.rroot, 'projects', H.slugOf(folder), `${f.id}.jsonl`);
  assert.equal(fs.statSync(got).size, 120 << 20);
  assert.equal(sha(got), sha(f.file));
  assert.deepEqual(ctx.adopted[0].sessionIds, [f.id]);
});

test('d) a peer without ho2 gets peer-outdated for a project too big for the legacy path, and still works for a small one', { timeout: 200000, skip: SKIP_BIG }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-e2e-d-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const f = sessionFixture(tmp, 120 << 20);
  const folder = path.join(tmp, 'receiver-proj');
  const ctx = await pair(t, { senderDir: f.work, senderRoot: f.sroot, receiverRoot: f.rroot, sessionIds: [f.id], receiverFolder: folder });
  const peer = ctx.sender.link.peers.get(ctx.receiverPub);
  peer.caps = peer.caps.filter((c) => c !== 'ho2');
  assert.equal(ctx.sender.link.peerHas(ctx.receiverPub, 'ho2'), false);
  const r = await ctx.sender.host.handOff(ctx.receiverPub, 'p1');
  assert.deepEqual([r.ok, r.reason], [false, 'peer-outdated']);
  assert.equal(fs.existsSync(folder), false);
  // the legacy path still works when it fits
  fs.rmSync(f.file);
  fs.writeFileSync(f.file, 'small session\n');
  const r2 = await run(ctx);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(fs.readFileSync(path.join(f.rroot, 'projects', H.slugOf(folder), `${f.id}.jsonl`), 'utf8'), 'small session\n');
});

test('e) a full-bundle retry after remote-fetch-failed is accepted without a second question and reuses the chosen folder', { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-e2e-e-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const { work } = remoteRepo(tmp);
  const folder = path.join(tmp, 'receiver-work');
  fs.mkdirSync(path.join(tmp, 'sroot'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'rroot'), { recursive: true });
  const ctx = await pair(t, { senderDir: work, senderRoot: path.join(tmp, 'sroot'), receiverRoot: path.join(tmp, 'rroot'), receiverFolder: folder });
  const realReceive = H.receiveCode;
  let calls = 0;
  H.receiveCode = async (...a) => { if (calls++ === 0) throw new Error('remote-fetch-failed'); return realReceive(...a); };
  t.after(() => { H.receiveCode = realReceive; });
  const r = await run(ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls, 2, 'the first (delta) try failed and one full retry followed');
  assert.equal(ctx.picks.length, 1, 'the folder was asked for once');
  assert.match(fs.readFileSync(path.join(ctx.sender.dir, 'link', 'handoff.log'), 'utf8'), /retry:full-bundle/);
  assert.equal(ctx.adopted.length, 1);
});
