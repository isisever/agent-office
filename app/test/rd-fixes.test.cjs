'use strict';
// Review fixes for remote desktop (2026-12-02): pairing flag, link close, token expiry, held keys, banner order, clipboard gating, audit.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../src/link-core.js');
const { Link } = require('../src/link.js');
const { bindPairFlag } = require('../src/rd-pair.js');
const { hostStream } = require('../src/rd-stream.js');
const { createInjector } = require('../src/rd-input.js');
const { createHost, auditLogger } = require('../src/rd-host.js');
const { FRAME } = require('../src/rd-core.js');

const A = 'aa'.repeat(32), B = 'bb'.repeat(32);

test('pairing flag is one-shot: the first paired consumes it, later pairings get no remote control', () => {
  const link = new EventEmitter(); const granted = [];
  link.setAllowRemoteDesktop = (pub, on) => granted.push([pub, on]);
  const flag = bindPairFlag(link);
  flag.set(true);
  link.emit('paired', { pub: A, kind: 'machine' });   // fires for inviter and joiner alike
  link.emit('paired', { pub: B, kind: 'machine' });
  assert.deepEqual(granted, [[A, true]]);
  assert.equal(flag.get(), false);
  flag.set(true); link.emit('paired', { pub: B, kind: 'controller' });   // phones never get it, and it is still consumed
  assert.equal(granted.length, 1); assert.equal(flag.get(), false);
});

test('rd-accept validates os linux', () => {
  const m = { t: 'rd-accept', id: 'ab'.repeat(8), server: 'ab'.repeat(32), token: 'cd'.repeat(32), os: 'linux', displays: [] };
  assert.ok(C.validateMessage(m));
  assert.equal(C.validateMessage({ ...m, os: 'plan9' }), null);
});

test('link connection close ends the remote desktop session', async () => {
  const real = Link.prototype.ensureSwarm; Link.prototype.ensureSwarm = function () { return null; };
  try {
    const l = new Link({ keyPair: { publicKey: Buffer.from(A, 'hex'), secretKey: Buffer.alloc(64) }, name: 'aa', devices: [{ pub: B, name: 'peer', own: true }], secrets: { [B]: 'ee'.repeat(32) } });
    l.persist = () => {};
    const conn = new EventEmitter(); conn.write = () => {}; conn.destroy = () => {}; conn.destroyed = false;
    l.session(conn, { pub: B, name: 'peer' }, 'test');
    l.rdSessions = new Map([['s1', { role: 'host', pub: B }]]);
    const ended = []; l.on('rd-end', (e) => ended.push([e.id, e.reason]));
    conn.emit('close');
    assert.deepEqual(ended, [['s1', 'offline']]);
    assert.equal(l.rdSessions.size, 0);
  } finally { Link.prototype.ensureSwarm = real; }
});

function fakeDht() {
  const servers = [];
  class Dht { static keyPair() { return { publicKey: Buffer.alloc(32, 7), secretKey: Buffer.alloc(64) }; } createServer(o) { const s = new EventEmitter(); s.closed = false; s.opts = o; s.listen = async () => {}; s.close = async () => { s.closed = true; }; servers.push(s); return s; } }
  return { dht: new Dht(), servers };
}
test('the session token expires after tokenMs (single use within 30 s): server closed, onExpire fired', async () => {
  const { dht, servers } = fakeDht(); let expired = 0;
  const hs = await hostStream({ dht, controllerPub: A, onSession: () => {}, onExpire: () => expired++, tokenMs: 40 });
  assert.ok(hs.token);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(expired, 1); assert.equal(servers[0].closed, true);
  assert.equal(servers[0].opts.firewall(Buffer.from(A, 'hex')), true, 'firewall rejects everyone once expired');
});

test('releaseAll emits key-ups for held keys on Windows (setFlags is a no-op there)', () => {
  const calls = []; const native = { move() {}, button: () => {}, wheel() {}, text() {}, key: (...a) => calls.push(['key', ...a]), setFlags() {} };
  const inj = createInjector({ native, platform: 'win32', getDisplay: () => ({ x: 0, y: 0, w: 100, h: 100 }) });
  inj.handle({ k: 'key', down: true, code: 'ControlLeft', mods: 2 }); inj.handle({ k: 'key', down: true, code: 'KeyC', mods: 2 });
  inj.handle({ k: 'key', down: false, code: 'KeyC', mods: 2 });
  calls.length = 0; inj.releaseAll();
  assert.deepEqual(calls, [['key', 0xa2, false, false]]);   // only ControlLeft is still held
  calls.length = 0; inj.releaseAll(); assert.equal(calls.length, 0);
});

function hostHarness(t, { want = { input: true, clip: true }, deps = {} } = {}) {
  const order = []; const windows = []; const audits = [];
  class Win extends EventEmitter { constructor(o) { super(); this.o = o; windows.push(this); order.push(o.closable === false ? 'banner' : 'capture'); this.webContents = Object.assign(new EventEmitter(), { id: windows.length, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() { this.destroyed = true; } }
  const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), desktopCapturer: { getSources: async () => [{ id: 's', display_id: '1' }] },
    screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, size: { width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }) } };
  const link = new EventEmitter(); link.rdEnd = (id, reason) => { ended.push(reason); link.emit('rd-end', { id, role: 'host', reason }); };
  const ended = []; let session = null; const frames = [];
  const inputs = []; const clips = [];
  createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => ({}), audit: (ev, f) => audits.push({ ev, ...f }),
    hostStream: async ({ onSession }) => { const raw = { send() {}, onFrame: (fn) => frames.push(fn), close() {} }; session = () => onSession(raw); return { server: 'ab'.repeat(32), token: 'cd'.repeat(32), close() {} }; },
    input: { onInputEvent: (e) => { inputs.push(e); order.push('input'); }, onClipboard: (x) => clips.push(x), stop() {} }, ...deps });
  const denied = [];
  link.emit('rd-open', { device: { pub: A, name: 'Peer' }, id: 'i1', want, accept: () => true, deny: (r) => denied.push(r) });
  return { order, windows, audits, frames, inputs, clips, ended, denied, link, start: async () => { await new Promise((r) => setImmediate(r)); await session(); } };
}
const inputFrame = () => ({ type: FRAME.INPUT, payload: require('../src/rd-core').packInput({ k: 'move', x: 1, y: 1 }) });

test('the banner is created before the capture window and before any input can be handled', async (t) => {
  const h = hostHarness(t); await h.start();
  assert.deepEqual(h.order.slice(0, 2), ['banner', 'capture']);
  for (const f of h.frames) f(inputFrame());
  assert.ok(h.order.indexOf('input') > h.order.indexOf('banner'));
});

test('banner window destroyed behind our back ends the session', async () => {
  const h = hostHarness(null); await h.start();
  h.windows[0].emit('closed');
  assert.deepEqual(h.ended, ['host-user']);
});

test('want.clip=false: host clipboard frames are ignored; want.input=false: input ignored', async () => {
  const h = hostHarness(null, { want: { input: false, clip: false } }); await h.start();
  for (const f of h.frames) { f(inputFrame()); f({ type: FRAME.CLIP, payload: Buffer.from('secret') }); }
  assert.equal(h.inputs.length, 0); assert.equal(h.clips.length, 0);
  const h2 = hostHarness(null, { want: { input: true, clip: true }, deps: { shareClipboard: () => false } }); await h2.start();
  for (const f of h2.frames) f({ type: FRAME.CLIP, payload: Buffer.from('x') });
  assert.equal(h2.clips.length, 0, 'host setting off beats the controller want');
  const h3 = hostHarness(null); await h3.start();
  for (const f of h3.frames) f({ type: FRAME.CLIP, payload: Buffer.from('ok') });
  assert.deepEqual(h3.clips, ['ok']);
});

test('audit: a denied rd-open is logged as JSON with a 16-byte key fingerprint', () => {
  const h = hostHarness(null, { deps: { perms: () => ({ screen: 'denied', accessibility: true }) } });
  return new Promise((r) => setImmediate(r)).then(() => {
    assert.deepEqual(h.denied, ['no-screen-permission']);
    const d = h.audits.find((a) => a.ev === 'deny');
    assert.equal(d.reason, 'no-screen-permission'); assert.equal(d.pub, A.slice(0, 32));
  });
});

test('audit file is rd-audit.jsonl, mode 0600, JSON lines, rotated at the size limit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rdaudit-'));
  const audit = auditLogger(dir, 300);
  for (let i = 0; i < 10; i++) audit('end', { id: `i${i}`, bytesOut: 123, clipOut: 1 });
  const f = path.join(dir, 'rd-audit.jsonl');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);   // NTFS has no POSIX mode bits
  assert.ok(fs.existsSync(`${f}.1`), 'rotated');
  for (const l of fs.readFileSync(f, 'utf8').trim().split('\n')) assert.equal(JSON.parse(l).ev, 'end');
  assert.ok(fs.statSync(f).size < 600);
});
