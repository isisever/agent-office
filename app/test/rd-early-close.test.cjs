'use strict';
// A stream that closes before any video arrives is an error (kept open, reason carried), never a silent "user" end.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const R = require('../src/rd-core.js');
const { openViewer, createViewer } = require('../src/rd-viewer.js');

function env() {
  const handlers = new Map(); const toPage = []; let destroyed = 0;
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 7, send: (...a) => toPage.push(a) }); }
    loadFile() { return Promise.resolve(); } isDestroyed() { return false; } destroy() { destroyed++; } }
  const ipcMain = { on: (c, fn) => handlers.set(c, fn), removeListener: (c) => handlers.delete(c) };
  let onFrame = () => {}; let onClose = () => {};
  const stream = { send() {}, onFrame: (fn) => { onFrame = fn; }, onClose: (fn) => { onClose = fn; }, close() {} };
  return { electron: { BrowserWindow: Win, ipcMain }, toPage, stream, frame: (f) => onFrame(f), close: () => onClose(), destroyed: () => destroyed };
}
const endFrame = (reason) => ({ type: R.FRAME.END, payload: Buffer.from(JSON.stringify({ reason })) });

test('openViewer: close before video keeps the window and reports early close with the host reason', async () => {
  const e = env(); const early = []; const logs = []; let closed = 0;
  await openViewer({ stream: e.stream, electron: e.electron, title: 't', clip: false, log: (...a) => logs.push(a), onClosed: () => closed++, onEarlyClose: (x) => { early.push(x); return false; } });
  e.frame(endFrame('capture-failed')); e.close();
  assert.deepEqual(early, [{ hostReason: 'capture-failed' }]);
  assert.equal(closed, 0); assert.equal(e.destroyed(), 0, 'window stays open');
  assert.ok(e.toPage.some((a) => a[0] === 'rd:view-error'), 'a generic error is shown when the caller did not handle it');
  assert.ok(logs.some((l) => l[1] === 'stream-closed' && l[2].hostReason === 'capture-failed'));
});

test('openViewer: close after the first config still closes the window quietly', async () => {
  const e = env(); let early = 0; let closed = 0;
  await openViewer({ stream: e.stream, electron: e.electron, title: 't', clip: false, onClosed: () => closed++, onEarlyClose: () => { early++; return true; } });
  e.frame({ type: R.FRAME.VIDEO_CONFIG, payload: Buffer.from(JSON.stringify({ codec: 'vp8', w: 1, h: 1 })) });
  e.close();
  assert.equal(early, 0); assert.equal(closed, 1);
});

function createEnv(extra = {}) {
  const e = env(); const link = Object.assign(new EventEmitter(), { keyPair: {}, ends: [], rdOpen: async () => ({ ok: true, id: 'abcd', accept: { server: 'x', token: 'y', os: 'win32', clip: false } }), rdEnd(id, r) { this.ends.push([id, r]); } });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'rdec-'));
  const T = (k) => k;
  const v = createViewer({ link, electron: e.electron, userData, T, dht: () => ({}), earlyGraceMs: 30, ...extra });
  return { e, link, userData, v };
}

test('createViewer: host END reason shows the specific message and ends with error, not user', async () => {
  const s = require('../src/rd-stream.js'); const orig = s.connectStream; const c = createEnv();
  s.connectStream = async () => c.e.stream;
  try {
    assert.deepEqual(await c.v.connect('p', 'host'), { ok: true });
    c.e.frame(endFrame('capture-failed')); c.e.close();
    assert.deepEqual(c.link.ends, [['abcd', 'error']]);
    const err = c.e.toPage.filter((a) => a[0] === 'rd:view-error').at(-1)[1];
    assert.equal(err.detail, 'main.rd.viewer.reasonCapture');
    const audit = fs.readFileSync(path.join(c.userData, 'link', 'rd-audit.jsonl'), 'utf8');
    assert.doesNotMatch(audit, /"reason":"user"/); assert.match(audit, /"reason":"error"/);
    assert.match(fs.readFileSync(path.join(c.userData, 'link', 'rd-debug.log'), 'utf8'), /stream-closed/);
    assert.equal(c.e.destroyed(), 0);
  } finally { s.connectStream = orig; }
});

test('createViewer: older host (no END frame) -> control-plane rd-end reason is shown; silence ends as error', async () => {
  const s = require('../src/rd-stream.js'); const orig = s.connectStream; s.connectStream = async () => c1.e.stream;
  const c1 = createEnv();
  try {
    await c1.v.connect('p', 'host'); c1.e.close();
    c1.link.emit('rd-end', { id: 'abcd', role: 'viewer', reason: 'capture-failed' });
    assert.equal(c1.e.toPage.filter((a) => a[0] === 'rd:view-error').at(-1)[1].detail, 'main.rd.viewer.reasonCapture');
    assert.equal(c1.v.active(), false);
    const c2 = createEnv(); s.connectStream = async () => c2.e.stream;
    await c2.v.connect('p', 'host'); c2.e.close();
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(c2.link.ends, [['abcd', 'error']]); assert.equal(c2.e.destroyed(), 0);
  } finally { s.connectStream = orig; }
});

test('hostStream: a bad proof is reported (onReject) and answered with an END frame', async () => {
  const { hostStream } = require('../src/rd-stream.js');
  const written = []; let rejected = null;
  const sock = Object.assign(new EventEmitter(), { end: (b) => written.push(b), destroy() {}, write() {} });
  const dht = { constructor: { keyPair: () => ({ publicKey: Buffer.alloc(32, 1) }) }, createServer: () => Object.assign(new EventEmitter(), { listen: async () => {}, close: async () => {} }) };
  const srv = dht.createServer; let server;
  dht.createServer = (o) => { server = srv(o); return server; };
  const hs = await hostStream({ dht, controllerPub: 'aa'.repeat(32), onSession() {}, onReject: (w) => { rejected = w; } });
  server.emit('connection', sock); sock.emit('data', Buffer.alloc(40, 9));
  assert.equal(rejected, 'bad-proof');
  const f = new R.FrameReader().push(written[0])[0];
  assert.equal(f.type, R.FRAME.END); assert.equal(JSON.parse(Buffer.from(f.payload).toString()).reason, 'auth');
  await hs.close();
});

test('createHost + real hostStream: capture-failed writes the END reason before the socket is destroyed', async () => {
  const { createHost } = require('../src/rd-host.js');
  const A = 'aa'.repeat(32);
  const order = []; const written = [];
  const sock = Object.assign(new EventEmitter(), { end: (b) => { order.push('end'); written.push(b); }, destroy: () => order.push('destroy'), write() {} });
  const dht = { constructor: { keyPair: () => ({ publicKey: Buffer.alloc(32, 1) }) }, createServer: () => { dht.server = Object.assign(new EventEmitter(), { listen: async () => {}, close: async () => {} }); return dht.server; } };
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() {} }
  const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, size: { width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }) } };
  const link = new EventEmitter(); link.rdEnd = (id, reason) => link.emit('rd-end', { id, role: 'host', reason });
  const logs = [];
  createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => dht,
    audit() {}, log: (...a) => logs.push(a), input: { onInputEvent() {}, onClipboard() {}, stop() {} },
    startCapture: async ({ stream }) => { setImmediate(() => { link.rdEnd('id1', 'capture-failed'); }); return { stop: () => stream.close() }; } });
  const proof = R.tokenProof; let token;
  link.emit('rd-open', { device: { pub: A, name: 'v' }, id: 'id1', want: { input: false, clip: false }, accept: (a) => { token = a.token; return true; }, deny() {} });
  await new Promise((r) => setTimeout(r, 20));
  const serverPub = Buffer.alloc(32, 1).toString('hex');
  dht.server.emit('connection', sock); sock.emit('data', proof(token, A, serverPub));
  await new Promise((r) => setTimeout(r, 50));
  const end = written.map((b) => new R.FrameReader().push(b)[0]).find((f) => f && f.type === R.FRAME.END);
  assert.ok(end, 'END frame written');
  assert.equal(JSON.parse(Buffer.from(end.payload).toString()).reason, 'capture-failed');
  assert.ok(order.indexOf('end') < (order.indexOf('destroy') < 0 ? 99 : order.indexOf('destroy')), 'end before destroy');
});

test('hostStream: a second chunk after a bad proof does not re-run the rejection', async () => {
  const { hostStream } = require('../src/rd-stream.js');
  let rejects = 0; const written = [];
  const sock = Object.assign(new EventEmitter(), { end: (b) => written.push(b), destroy() {}, write() {} });
  const dht = { constructor: { keyPair: () => ({ publicKey: Buffer.alloc(32, 1) }) }, createServer: () => { dht.server = Object.assign(new EventEmitter(), { listen: async () => {}, close: async () => {} }); return dht.server; } };
  const hs = await hostStream({ dht, controllerPub: 'aa'.repeat(32), onSession() {}, onReject: () => { rejects++; } });
  dht.server.emit('connection', sock); sock.emit('data', Buffer.alloc(40, 9)); sock.emit('data', Buffer.alloc(40, 9));
  assert.equal(rejects, 1); assert.equal(written.length, 1);
  await hs.close();
});
