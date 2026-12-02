'use strict';
// Second round of remote desktop review fixes (2026-12-02): dropRd resolves pending opens, link-level denials are audited,
// bytesIn counts input, idle ends as 'idle', late sockets cannot authenticate, clipboard baseline, AltGr/Alt filter, sealed clipboard switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../src/link-core.js');
const { Link } = require('../src/link.js');
const { hostStream } = require('../src/rd-stream.js');
const { createHost, auditLogger } = require('../src/rd-host.js');
const { createClipSync } = require('../src/rd-clip.js');
const { FRAME, tokenProof } = require('../src/rd-core.js');
const { createKeyFilter } = require('../renderer/rd-keys.js');

const A = 'aa'.repeat(32), B = 'bb'.repeat(32);

function mkLink(devices) {
  const real = Link.prototype.ensureSwarm; Link.prototype.ensureSwarm = function () { return null; };
  try {
    const l = new Link({ keyPair: { publicKey: Buffer.from(A, 'hex'), secretKey: Buffer.alloc(64) }, name: 'aa', devices, secrets: { [B]: 'ee'.repeat(32) } });
    l.persist = () => {};
    return l;
  } finally { Link.prototype.ensureSwarm = real; }
}

test('dropRd resolves a pending viewer open instead of leaving it hanging', async () => {
  const l = mkLink([{ pub: B, name: 'peer', own: true }]);
  let resolved; const p = new Promise((r) => { resolved = r; });
  l.rdSessions = new Map([['s1', { role: 'viewer', pub: B, state: 'pending', resolve: resolved, timer: setTimeout(() => {}, 60000) }]]);
  l.dropRd(B, 'revoked', false);
  assert.deepEqual(await p, { ok: false, reason: 'revoked' });
  assert.equal(l.rdSessions.size, 0);
});

test('a link-level refusal emits rd-denied (audited) and sends rd-deny', () => {
  const l = mkLink([{ pub: B, name: 'peer', own: true }]);   // own but the sealed remote-desktop switch is off
  l.peers.set(B, { v: 3, caps: ['rd'] });
  const sent = []; l.write = (_c, m) => sent.push(m);
  const denied = []; l.on('rd-denied', (e) => denied.push([e.id, e.reason, e.device.pub]));
  l.handleRd({}, { pub: B }, { t: 'rd-open', id: 'i1', want: {}, view: {} });
  assert.deepEqual(denied, [['i1', 'off', B]]);
  assert.equal(sent[0].t, 'rd-deny');
});

function hostHarness({ want = { input: true, clip: true } } = {}) {
  const audits = []; const frames = [];
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() {} }
  const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), desktopCapturer: { getSources: async () => [{ id: 's', display_id: '1' }] },
    screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, size: { width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }) } };
  const link = new EventEmitter(); link.rdEnd = (id, reason) => link.emit('rd-end', { id, role: 'host', reason });
  let session = null;
  createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => ({}), audit: (ev, f) => audits.push({ ev, ...f }),
    hostStream: async ({ onSession }) => { const raw = { send() {}, onFrame: (fn) => frames.push(fn), close() {} }; session = () => onSession(raw); return { server: 'ab'.repeat(32), token: 'cd'.repeat(32), close() {} }; },
    input: { onInputEvent() {}, onClipboard() {}, stop() {} } });
  link.emit('rd-open', { device: { pub: A, name: 'Peer' }, id: 'i1', want, accept: () => true, deny() {} });
  return { link, audits, frames, start: async () => { await new Promise((r) => setImmediate(r)); await session(); } };
}

test('audit: link-level denials reach the audit log; bytesIn counts input frames', async () => {
  const h = hostHarness(); await h.start();
  h.link.emit('rd-denied', { device: { pub: B, name: 'Other' }, id: 'x1', reason: 'paused' });
  const d = h.audits.find((a) => a.ev === 'deny' && a.id === 'x1');
  assert.equal(d.reason, 'paused'); assert.equal(d.pub, B.slice(0, 32)); assert.equal(d.role, 'host');
  const payload = require('../src/rd-core').packInput({ k: 'move', x: 1, y: 1 });
  for (const f of h.frames) f({ type: FRAME.INPUT, payload });
  h.link.rdEnd('i1', 'host-user');
  const end = h.audits.find((a) => a.ev === 'end');
  assert.equal(end.bytesIn, payload.length); assert.equal(end.inputEvents, 1);
});

test('the audit file lives under userData/link/', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rdlink-'));
  const sub = path.join(dir, 'link');
  auditLogger(sub)('start', { id: 'a' });
  assert.ok(fs.existsSync(path.join(sub, 'rd-audit.jsonl')));
  const h = require('../src/rd-host.js'); assert.equal(typeof h.createHost, 'function');
  assert.match(fs.readFileSync(require.resolve('../src/rd-host.js'), 'utf8'), /auditLogger\(path\.join\(userData, 'link'\)\)/);
});

function fakeDht() {
  const servers = [];
  class Dht { static keyPair() { return { publicKey: Buffer.alloc(32, 7), secretKey: Buffer.alloc(64) }; }
    createServer(o) { const s = new EventEmitter(); s.closed = false; s.opts = o; s.listen = async () => {}; s.close = async () => { s.closed = true; }; servers.push(s); return s; } }
  return { dht: new Dht(), servers };
}
const fakeSock = () => { const s = new EventEmitter(); s.destroyed = false; s.destroy = () => { if (!s.destroyed) { s.destroyed = true; s.emit('close'); } }; s.write = () => true; return s; };

test('idle ends the session with reason idle (onIdle fires before the socket closes)', async () => {
  const { dht, servers } = fakeDht(); const calls = [];
  const hs = await hostStream({ dht, controllerPub: A, onSession: () => {}, onIdle: () => calls.push('idle'), onClose: () => calls.push('close'), idleMs: 30 });
  const sock = fakeSock(); servers[0].emit('connection', sock);
  sock.emit('data', tokenProof(hs.token, A, hs.server));
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(calls, ['idle', 'close']);
  // and the host maps it to the link reason
  const h = hostHarness(); await h.start();
  const ended = []; h.link.on('rd-end', (e) => ended.push(e.reason)); h.link.rdEnd('i1', 'idle');
  assert.deepEqual(ended, ['idle']);
});

test('a socket connected before expiry cannot authenticate after expiry or close; open sockets are destroyed', async () => {
  const { dht, servers } = fakeDht(); let sessions = 0;
  const hs = await hostStream({ dht, controllerPub: A, onSession: () => sessions++, tokenMs: 40 });
  const late = fakeSock(); servers[0].emit('connection', late);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(late.destroyed, true, 'expiry destroys a half-open socket');
  late.emit('data', tokenProof(hs.token, A, hs.server));
  assert.equal(sessions, 0);
  const { dht: d2, servers: s2 } = fakeDht(); let n = 0;
  const h2 = await hostStream({ dht: d2, controllerPub: A, onSession: () => n++ });
  const sock = fakeSock(); s2[0].emit('connection', sock);
  h2.close();
  assert.equal(sock.destroyed, true);
  sock.emit('data', tokenProof(h2.token, A, h2.server));
  assert.equal(n, 0);
});

test('rd-clip: a first read that throws baselines to empty and syncing continues', () => {
  const sent = []; let reads = 0; let value = '';
  const timers = [];
  const clip = createClipSync({ clipboard: { readText: () => { if (reads++ === 0) throw new Error('boom'); return value; }, writeText() {} }, sendText: (t) => sent.push(t),
    setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer() {} });
  clip.start();
  value = 'hello';
  for (let i = 0; i < 6 && sent.length === 0 && timers.length; i++) timers.shift()();   // poll tick schedules the flush; run it
  clip.stop();
  assert.deepEqual(sent, ['hello']);
});

test('key filter: AltGr text carries no Control; plain Alt only travels with a following key', () => {
  const out = []; const f = createKeyFilter((e) => out.push(e));
  const ev = (o) => ({ key: 'x', code: 'KeyX', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, getModifierState: () => false, ...o });
  // AltGr + Q (@ on a Turkish layout): ControlLeft down, AltGraph down, text, then releases
  f.down(ev({ key: 'Control', code: 'ControlLeft', ctrlKey: true }));
  f.down(ev({ key: 'AltGraph', code: 'AltRight', ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' }));
  f.down(ev({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' }));
  f.up(ev({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' }));
  f.up(ev({ key: 'AltGraph', code: 'AltRight' })); f.up(ev({ key: 'Control', code: 'ControlLeft' }));
  assert.deepEqual(out, [{ k: 'text', text: '@' }]);
  out.length = 0;
  // a lone Alt tap sends nothing
  f.down(ev({ key: 'Alt', code: 'AltLeft', altKey: true })); f.up(ev({ key: 'Alt', code: 'AltLeft' }));
  assert.deepEqual(out, []);
  // Alt + Tab: Alt is sent before Tab, and released after
  f.down(ev({ key: 'Alt', code: 'AltLeft', altKey: true })); f.down(ev({ key: 'Tab', code: 'Tab', altKey: true })); f.up(ev({ key: 'Tab', code: 'Tab', altKey: true })); f.up(ev({ key: 'Alt', code: 'AltLeft' }));
  assert.deepEqual(out.map((e) => `${e.code}:${e.down}`), ['AltLeft:true', 'Tab:true', 'Tab:false', 'AltLeft:false']);
  out.length = 0;
  // real Ctrl+C still works
  f.down(ev({ key: 'Control', code: 'ControlLeft', ctrlKey: true })); f.down(ev({ key: 'c', code: 'KeyC', ctrlKey: true })); f.up(ev({ key: 'c', code: 'KeyC', ctrlKey: true })); f.up(ev({ key: 'Control', code: 'ControlLeft' }));
  assert.deepEqual(out.map((e) => `${e.code}:${e.down}`), ['ControlLeft:true', 'KeyC:true', 'KeyC:false', 'ControlLeft:false']);
});

test('shareClipboard is a sealed restriction: default on, off only when the sealed set lists the device', () => {
  const raw = [{ pub: B, name: 'peer', own: true, shareClipboard: true }];
  assert.equal(C.sealOwn(raw, [B], [], [B], [])[0].shareClipboard, true);
  assert.equal(C.sealOwn(raw, [B], [], [B], [B])[0].shareClipboard, false);
  assert.equal(C.sealOwn([{ ...raw[0], shareClipboard: false }], [B], [], [B], [])[0].shareClipboard, true, 'devices.json alone cannot change it');
  assert.deepEqual(C.noClipKeys([{ pub: B, shareClipboard: false }, { pub: A }]), [B]);
});
