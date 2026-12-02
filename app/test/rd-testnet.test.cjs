'use strict';
// Remote desktop integration on a local HyperDHT testnet: a real host (rd-host createHost + rd-stream + rd-session input
// and clipboard glue) and a viewer-side stream, linked through an in-process control-plane EventEmitter.
// offer -> accept (clip on and off) -> frames -> input -> every end reason. Only the Electron window/capture and the
// native addon are fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const crypto = require('node:crypto');
const os = require('node:os');
const R = require('../src/rd-core.js');
const { createHost } = require('../src/rd-host.js');
const { createHostInput } = require('../src/rd-session.js');

let DHT, createTestnet, S;
try { DHT = require('hyperdht'); createTestnet = require('hyperdht/testnet'); S = require('../src/rd-stream.js'); } catch { /* skipped below */ }

const until = async (cond, ms = 8000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition'); await new Promise((r) => setTimeout(r, 15)); } };

function fakeNative() {
  const calls = [];
  const rec = (n) => (...a) => calls.push([n, ...a]);
  return { calls, move: rec('move'), button: rec('button'), wheel: rec('wheel'), key: rec('key'), text: rec('text'), setFlags: rec('setFlags') };
}

/** One host plus one controller device; returns helpers to run a session. */
async function rig(t, { native = fakeNative(), online = true } = {}) {
  const net = await createTestnet(3); t.after(() => net.destroy());
  const mk = () => new DHT({ bootstrap: net.bootstrap });
  const hostDht = mk(), viewerDht = mk(); t.after(async () => { await Promise.all([hostDht.destroy(), viewerDht.destroy()]); });
  const kp = DHT.keyPair(crypto.randomBytes(32));
  const audits = []; const clipboard = { text: 'host-original', readText() { return this.text; }, writeText(x) { this.text = x; } };
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 7, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() {} }
  const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), clipboard, desktopCapturer: { getSources: async () => [{ id: 's', display_id: '1' }] },
    screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1000, height: 500 }, size: { width: 1000, height: 500 }, workArea: { x: 0, y: 0, width: 1000, height: 500 } }) } };
  const link = new EventEmitter(); link.rdEnd = (id, reason) => link.emit('rd-end', { id, role: 'host', reason }); link.isOnline = () => online;
  const host = createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => hostDht,
    audit: (ev, f) => audits.push({ ev, ...f }), closeGraceMs: 30, shareClipboard: () => true,
    createHostInput: (o) => createHostInput({ ...o, native, clipboard }) });
  /** offer (the control-plane rd-open) -> the accept payload the viewer receives, or the deny reason */
  const offer = (id, want) => new Promise((resolve) => link.emit('rd-open', { device: { pub: kp.publicKey.toString('hex'), name: 'Peer' }, id, want, accept: (p) => { resolve({ accepted: p }); return true; }, deny: (r) => resolve({ denied: r }) }));
  const connect = async (accepted) => { const c = await S.connectStream({ dht: viewerDht, keyPair: kp, server: accepted.server, token: accepted.token }); const frames = []; c.onFrame((f) => frames.push(f));
    await until(() => electron.ipcMain.listenerCount('rd:cap-chunk') > 0);   // host capture is wired (frames sent earlier would be dropped)
    return { c, frames }; };
  const ends = () => audits.filter((a) => a.ev === 'end').map((a) => a.reason);
  return { link, host, electron, audits, clipboard, native, offer, connect, ends };
}
const skip = () => !DHT;
const opts = { timeout: 60000 };

test('offer -> accept (clip on) -> frames both ways -> input -> clipboard -> viewer ends with user', opts, async (t) => {
  if (skip()) return t.skip('hyperdht not available');
  const h = await rig(t);
  const { accepted } = await h.offer('s1', { input: true, clip: true, os: process.platform });
  assert.ok(accepted && accepted.server && accepted.token, 'accept carries the stream endpoint');
  assert.equal(accepted.clip, true); assert.equal(accepted.displays[0].w, 1000);
  const { c, frames } = await h.connect(accepted);
  // host -> viewer: video config and a keyframe chunk (as the capture window would emit them)
  const sender = { id: 7 };
  h.electron.ipcMain.emit('rd:cap-config', { sender }, { codec: 'vp8', w: 1000, h: 500 });
  h.electron.ipcMain.emit('rd:cap-chunk', { sender }, true, 1234, Buffer.from('frame-data'));
  await until(() => frames.length >= 2);
  assert.equal(frames[0].type, R.FRAME.VIDEO_CONFIG); assert.deepEqual(JSON.parse(frames[0].payload.toString()), { codec: 'vp8', w: 1000, h: 500 });
  assert.equal(frames[1].type, R.FRAME.VIDEO_CHUNK); assert.equal(frames[1].payload[0], 1, 'keyframe flag'); assert.equal(frames[1].payload.subarray(9).toString(), 'frame-data');
  // viewer -> host: input events reach the native injector
  c.send(R.FRAME.INPUT, R.packInput({ k: 'move', x: 32768, y: 0 }));
  c.send(R.FRAME.INPUT, R.packInput({ k: 'key', code: 'KeyA', down: 1, mods: 0 }));
  await until(() => h.native.calls.some((x) => x[0] === 'move') && h.native.calls.some((x) => x[0] === 'key'));
  // viewer -> host clipboard
  c.send(R.FRAME.CLIP, Buffer.from('from-viewer'));
  await until(() => h.clipboard.text === 'from-viewer');
  // host -> viewer clipboard (polled, debounced)
  h.clipboard.text = 'from-host';
  await until(() => frames.some((f) => f.type === R.FRAME.CLIP && f.payload.toString() === 'from-host'), 10000);
  assert.ok(h.host.active());
  h.link.emit('rd-end', { id: 's1', role: 'host', reason: 'user' });   // the viewer ended it on the control plane
  assert.deepEqual(h.ends(), ['user']); assert.equal(h.host.active(), false);
  const end = h.audits.find((a) => a.ev === 'end'); assert.ok(end.inputEvents >= 2 && end.clipIn === 1);
  c.close();
});

test('accept with clip off: clipboard frames are dropped in both directions, input still works', opts, async (t) => {
  if (skip()) return t.skip('hyperdht not available');
  const h = await rig(t);
  const { accepted } = await h.offer('s2', { input: true, clip: false });
  assert.equal(accepted.clip, false);
  const { c, frames } = await h.connect(accepted);
  c.send(R.FRAME.CLIP, Buffer.from('should-not-land'));
  c.send(R.FRAME.INPUT, R.packInput({ k: 'button', b: 0, down: 1 }));
  await until(() => h.native.calls.some((x) => x[0] === 'button'));
  h.clipboard.text = 'host-secret';
  await new Promise((r) => setTimeout(r, 1300));   // longer than the clipboard poll + debounce
  assert.equal(h.clipboard.text, 'host-secret', 'viewer clipboard never written to the host');
  assert.equal(frames.some((f) => f.type === R.FRAME.CLIP), false, 'host clipboard never sent to the viewer');
  h.host.end('host-user');
  assert.deepEqual(h.ends(), ['host-user']);
  c.close();
});

test('accept with input off: events are ignored, nothing reaches the native module', opts, async (t) => {
  if (skip()) return t.skip('hyperdht not available');
  const h = await rig(t);
  const { accepted } = await h.offer('s3', { input: false, clip: true });
  const { c } = await h.connect(accepted);
  c.send(R.FRAME.INPUT, R.packInput({ k: 'move', x: 1, y: 1 }));
  c.send(R.FRAME.CLIP, Buffer.from('clip-still-works'));
  await until(() => h.clipboard.text === 'clip-still-works');
  assert.equal(h.native.calls.length, 0);
  h.host.end(); c.close();
});

test('native module missing: fails soft (stream and clipboard work, input disabled with an audited reason)', opts, async (t) => {
  if (skip()) return t.skip('hyperdht not available');
  const h = await rig(t, { native: null });
  const { accepted } = await h.offer('s4', { input: true, clip: true });
  assert.ok(accepted, 'the session is still accepted');
  const { c } = await h.connect(accepted);
  c.send(R.FRAME.INPUT, R.packInput({ k: 'move', x: 5, y: 5 }));
  c.send(R.FRAME.CLIP, Buffer.from('clip-ok'));
  await until(() => h.clipboard.text === 'clip-ok');
  const a = h.audits.find((x) => x.ev === 'input-unavailable');
  assert.ok(a && /^missing-module/.test(a.reason), `audited reason: ${a && a.reason}`);
  assert.ok(h.host.active()); h.host.end(); c.close();
});

test('end reasons: viewer socket closes -> offline when the peer link is gone, error when it is still up', opts, async (t) => {
  if (skip()) return t.skip('hyperdht not available');
  for (const [online, want] of [[false, 'offline'], [true, 'error']]) {
    const h = await rig(t, { online });
    const { accepted } = await h.offer('s5', { input: true, clip: true });
    const { c } = await h.connect(accepted);
    c.close();
    await until(() => h.ends().length === 1);
    assert.deepEqual(h.ends(), [want]);
  }
});

test('end reasons: host-initiated end, a second offer while live is denied busy, and the slot frees afterwards', opts, async (t) => {
  if (skip()) return t.skip('hyperdht not available');
  const h = await rig(t);
  const { accepted } = await h.offer('s6', { input: true, clip: true });
  const { c } = await h.connect(accepted);
  assert.deepEqual(await h.offer('s7', { input: true, clip: true }), { denied: 'busy' });
  h.host.end('host-user');
  assert.deepEqual(h.ends(), ['host-user']);
  const again = await h.offer('s8', { input: true, clip: false });
  assert.ok(again.accepted); h.host.end(); c.close();
});
