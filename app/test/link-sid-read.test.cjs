// Behavioural tests for reading a requested session over the link: the peer/controller split, the controller flag
// (set from the connection role, never from a message) and the feed ending when the session is gone.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../src/link-core.js');
const P = require('../src/projects.js');
const TIO = require('../src/transfer-io.js');
const { Link } = require('../src/link.js');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sid-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const proj = path.join(home, 'work', 'shop');
  const other = path.join(home, 'work', 'other');
  for (const d of [proj, other]) fs.mkdirSync(d, { recursive: true });
  const put = (dir, sid) => {
    const h = P.historyDir(dir, undefined, home);
    fs.mkdirSync(h, { recursive: true });
    fs.writeFileSync(path.join(h, `${sid}.jsonl`), '{}\n');
    return path.join(h, `${sid}.jsonl`);
  };
  return { home, proj, other, put };
}

test('peer sess-open: a sid that is not a live tab is rejected, even when a transcript exists', (t) => {
  const f = fixture(t);
  const past = f.put(f.proj, 'past-1');
  const live = f.put(f.proj, 'live-1');
  const tabs = [{ sid: 'live-1', dir: f.proj, configDir: undefined }];
  const peer = (sid) => TIO.linkSidTranscript({ controller: false, sid, dir: f.proj, configDir: undefined, liveTabs: tabs, home: f.home });
  assert.deepEqual(peer('past-1'), { reason: 'unknown-session' });   // on disk, but not a live tab
  assert.deepEqual(peer('nope'), { reason: 'unknown-session' });
  assert.deepEqual(peer(''), { reason: 'unknown-session' });
  assert.deepEqual(peer('live-1'), { file: live });
  assert.deepEqual(TIO.linkSidTranscript({ controller: false, sid: 'past-1', dir: f.proj, liveTabs: [], home: f.home }), { reason: 'unknown-session' });
  assert.ok(fs.existsSync(past));
});

test('controller sess-open: reads a past session of the project folder only, unknown-session on a miss', (t) => {
  const f = fixture(t);
  const past = f.put(f.proj, 'past-1');
  f.put(f.other, 'foreign-1');   // another project's folder is never searched
  const ctl = (sid) => TIO.linkSidTranscript({ controller: true, sid, dir: f.proj, configDir: undefined, liveTabs: [], home: f.home });
  assert.deepEqual(ctl('past-1'), { file: past });
  assert.deepEqual(ctl('foreign-1'), { reason: 'unknown-session' });
  assert.deepEqual(ctl('missing'), { reason: 'unknown-session' });
  assert.deepEqual(ctl('../past-1'), { reason: 'unknown-session' });
  assert.deepEqual(ctl(''), { reason: 'unknown-session' });
});

function fakeLink(caps, kind) {
  const pub = (kind === 'controller' ? 'cc' : 'dd').repeat(32);
  const l = Object.create(Link.prototype);
  EventEmitter.call(l);
  const dev = kind === 'controller' ? { pub, name: 'Phone', kind: 'controller', own: false, ctl: true } : { pub, name: 'Laptop', addedAt: 0, own: true, allowHandoff: false, allowAccounts: false };
  Object.assign(l, { devices: [dev], secrets: { [pub]: 'ee'.repeat(32) }, peers: new Map([[pub, { caps }]]), sessOut: new Map(), sessOpens: new Map(), ctlConns: new Map(), now: () => 1000 });
  l.sealed = () => l.devices;
  l.write = () => true;
  l.emit = EventEmitter.prototype.emit.bind(l);
  l.on = EventEmitter.prototype.on.bind(l);
  return { l, dev, conn: { destroyed: false, destroy() {} } };
}

test('the controller flag comes from the connection role: a peer claiming it is ignored', () => {
  const peer = fakeLink(['sess'], 'peer');
  const opened = [];
  peer.l.on('sess-open', (o) => opened.push(o));
  const msg = { t: 'sess-open', id: 'a', project: 'p1', sid: 's-1', controller: true };
  assert.equal(C.validateMessage(msg).controller, undefined);   // the wire validator drops it
  peer.l.receiveSessOpen(peer.conn, peer.dev, msg);   // even a raw message that kept the field
  assert.equal(opened.length, 1);
  assert.equal(opened[0].controller, undefined);
  assert.equal(opened[0].sid, 's-1');
  const phone = fakeLink(['ctl', 'sess', 'ctl2'], 'controller');
  const got = [];
  phone.l.on('sess-open', (o) => got.push(o));
  phone.l.ctlSessOpen(phone.conn, phone.dev, { t: 'sess-open', id: 'b', project: 'p1', sid: 's-1' });
  assert.equal(got.length, 1);
  assert.equal(got[0].controller, true);
});

test('feed: unknown-session from a later read ends the stream through link.endSess', async (t) => {
  const { setupLink } = require('../src/link-host.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-feed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let captured = null;
  const realOn = Link.prototype.on;
  Link.prototype.on = function (ev, fn) { captured = this; return realOn.call(this, ev, fn); };
  t.after(() => { Link.prototype.on = realOn; });
  const calls = [];
  const file = path.join(dir, 's-1.jsonl');
  fs.writeFileSync(file, '');
  let gone = false;
  const host = setupLink({
    app: { getPath: () => dir, getVersion: () => '0.23.0' },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain', encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
    ipcMain: { handle: () => {} }, send: () => {}, notify: () => {}, T: (k) => k, loginOf: () => 'in', reportsDir: path.join(dir, 'r'),
    projects: () => [{ id: 'p1', name: 'shop', engine: 'claude' }], tabState: () => 'ready', type: () => {},
    sessionOf: (id, sid, controller) => { calls.push([id, sid, controller]); return gone ? { reason: 'unknown-session' } : { file }; },
  });
  t.after(() => host.destroy());
  host.devices();
  const link = captured;
  const ended = [];
  link.endSess = (key, reason, why) => ended.push([key, reason, why]);
  link.sessPush = () => true;
  link.emit('sess-open', { key: 'k1', device: { pub: 'aa'.repeat(32), name: 'Phone' }, id: 'k1', project: 'p1', sid: 's-1', controller: true, refuse: () => {} });
  assert.deepEqual(ended, []);   // the first read found the session
  assert.deepEqual(calls[0], ['p1', 's-1', true]);
  gone = true;   // its tab closed: the next poll ends the stream
  await new Promise((r) => setTimeout(r, 1300));
  assert.deepEqual(ended, [['k1', 'unknown-session', 'closed']]);
});
