'use strict';
// Round 4 remote-desktop fixes: host clipboard switch mid-session, audit ordering, viewer clipboard watcher and connect slot, rdc round trip.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../src/rd-core.js');
const { createHost } = require('../src/rd-host.js');
const { createHostInput } = require('../src/rd-session.js');
const { openViewer, createViewer } = require('../src/rd-viewer.js');

const A = 'aa'.repeat(32);

function hostH({ allowed = { v: true }, rdStillAllowed, createInput, startCapture } = {}) {
  let inputStops = 0;
  let outSkip = null;
  const audits = []; const frames = []; const hostStreams = []; const sent = [];
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() {} }
  const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), desktopCapturer: { getSources: async () => [{ id: 's', display_id: '1' }] },
    screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, size: { width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }) } };
  const link = new EventEmitter(); link.rdEnd = (id, reason) => link.emit('rd-end', { id, role: 'host', reason });
  if (rdStillAllowed) link.rdStillAllowed = rdStillAllowed;
  const clips = []; let accepted = null;
  createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => ({}), audit: (ev, f) => audits.push({ ev, ...f }),
    shareClipboard: () => allowed.v,
    ...(startCapture ? { startCapture } : {}),
    hostStream: async ({ onSession }) => { hostStreams.push(onSession); return { server: 'ab'.repeat(32), token: 'cd'.repeat(32), close() {} }; },
    ...(createInput ? { createHostInput: (o) => { outSkip = o.onClipSkip; return { onInputEvent() {}, onClipboard() {}, stop() {} }; } } : { input: { onInputEvent() {}, onClipboard: (t) => clips.push(t), stop() { inputStops++; } } }) });
  link.emit('rd-open', { device: { pub: A, name: 'Peer' }, id: 'i1', want: { input: true, clip: true }, accept: (a) => { accepted = a; return true; }, deny() {} });
  return { inputStops: () => inputStops, outSkip: (n) => outSkip(n, R.MAX_CLIP_TEXT_BYTES), audits, frames, clips, sent, link, accepted: () => accepted,
    start: async () => { await new Promise((r) => setImmediate(r)); await hostStreams[0]({ send: (t, p) => sent.push([t, p]), onFrame: (fn) => frames.push(fn), close() {} }); } };
}
const clipFrame = (text) => ({ type: R.FRAME.CLIP, payload: Buffer.from(text) });

test('host: switching shareClipboard off mid-session stops inbound clipboard', async () => {
  const allowed = { v: true }; const h = hostH({ allowed }); await h.start();
  assert.equal(h.accepted().clip, true, 'accept tells the viewer the clipboard is granted');
  h.frames[0](clipFrame('one'));
  assert.deepEqual(h.clips, ['one']);
  allowed.v = false;
  await new Promise((r) => setTimeout(r, 300));   // past the rate limit window: only the switch can be the reason
  h.frames[0](clipFrame('two'));
  assert.deepEqual(h.clips, ['one']);
});

test('host input: outgoing watcher stops sending when the switch flips', () => {
  let text = 'a'; const sent = []; let allowed = true;
  const clipboard = { readText: () => text, writeText() {} };
  const inp = createHostInput({ electron: {}, native: null, clipboard, stream: { send: (t, p) => sent.push(String(p)) }, clipAllowed: () => allowed });
  assert.equal(typeof inp.onClipboard, 'function');
  allowed = false; inp.onClipboard('x'); inp.stop();
  assert.deepEqual(sent, []);
});

test('host: oversize clip is audited only after the rate limit and permission checks', async () => {
  const h = hostH({ rdStillAllowed: () => false }); await h.start();
  const big = 'x'.repeat(R.MAX_CLIP_TEXT_BYTES + 1);
  for (let i = 0; i < 20; i++) h.frames[0](clipFrame(big));
  assert.equal(h.audits.filter((a) => a.ev === 'clip-skipped').length, 0, 'revoked session: no clip audit lines');
  const ok = hostH(); await ok.start();
  for (let i = 0; i < 20; i++) ok.frames[0](clipFrame(big));
  assert.equal(ok.audits.filter((a) => a.ev === 'clip-skipped').length, 1, 'rate limited: one audit line in the window');
});

function viewerEnv() {
  const handlers = new Map(); const sentToRenderer = [];
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 7, send: (...a) => sentToRenderer.push(a) }); }
    loadFile() { return Promise.resolve(); } isDestroyed() { return false; } destroy() {} }
  const ipcMain = { on: (c, fn) => handlers.set(c, fn), removeListener: (c) => handlers.delete(c) };
  let polls = 0; const clipboard = { readText: () => { polls++; return 'local'; }, writeText() {} };
  const sent = [];
  const stream = { send: (t, p) => sent.push([t, p]), onFrame() {}, onClose() {}, close() {} };
  return { electron: { BrowserWindow: Win, ipcMain, clipboard }, handlers, sentToRenderer, polls: () => polls, sent, stream };
}

test('viewer with clip off: no watcher, nothing sent, toolbar told off', async () => {
  const e = viewerEnv();
  const v = await openViewer({ stream: e.stream, electron: e.electron, title: 't', clip: false });
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(e.polls(), 0, 'clipboard never read');
  assert.deepEqual(e.sent, []);
  assert.deepEqual(e.sentToRenderer.at(-1), ['rd:view-ready', { clip: false, clipAvail: false, strings: {} }]);
  e.handlers.get('rd:view-clip-enabled')({ sender: { id: 7 } }, true);   // cannot be switched on when never granted
  e.handlers.get('rd:view-clip')({ sender: { id: 7 } }, 'pasted');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(e.polls(), 0); assert.deepEqual(e.sent, []);
  v.close();
});

test('viewer with clip on: toolbar on, toggle off stops the watcher, toggle on restarts it', async () => {
  const e = viewerEnv();
  const v = await openViewer({ stream: e.stream, electron: e.electron, title: 't', clip: true });
  assert.deepEqual(e.sentToRenderer.at(-1), ['rd:view-ready', { clip: true, clipAvail: true, strings: {} }]);
  await new Promise((r) => setTimeout(r, 1200));
  const n = e.polls(); assert.ok(n > 0, 'watcher polls while on');
  e.handlers.get('rd:view-clip-enabled')({ sender: { id: 7 } }, false);
  const after = e.polls(); await new Promise((r) => setTimeout(r, 1200));
  assert.equal(e.polls(), after, 'stopped');
  e.handlers.get('rd:view-clip-enabled')({ sender: { id: 7 } }, true);
  await new Promise((r) => setTimeout(r, 1200));
  assert.ok(e.polls() > after, 'restarted');
  v.close();
});

test('viewer: two fast connects open one session (connecting slot)', async () => {
  const e = viewerEnv(); let opens = 0; const ended = [];
  const link = Object.assign(new EventEmitter(), { keyPair: {}, rdEnd: (id, r) => ended.push([id, r]),
    rdOpen: async () => { opens++; await new Promise((r) => setTimeout(r, 30)); return { ok: false, reason: 'timeout' }; } });
  const viewer = createViewer({ link, electron: e.electron, userData: os.tmpdir(), dht: () => ({}) });
  const [a, b] = await Promise.all([viewer.connect(A, 'p', {}), viewer.connect(A, 'p', {})]);
  assert.equal(opens, 1);
  assert.deepEqual([a.reason, b.reason].sort(), ['busy', 'timeout']);
  assert.equal(viewer.active(), false, 'slot freed after a failed connect');
  await viewer.connect(A, 'p', {}); assert.equal(opens, 2);
});

test('rdc sealed set: the clipboard-off device round-trips through link-host (keys.bin and own.bin)', async (t) => {
  const { setupLink } = require('../src/link-host.js');
  const Link = require('../src/link.js').Link || require('../src/link.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-rdc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const realOn = Link.prototype.on; let captured = null;
  Link.prototype.on = function (ev, fn) { captured = this; return realOn.call(this, ev, fn); };
  t.after(() => { Link.prototype.on = realOn; });
  const mk = () => { captured = null; const h = setupLink({
    app: { getPath: () => dir, getVersion: () => '0.23.0' },
    safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain', encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
    ipcMain: { handle: () => {} }, send: () => {}, notify: () => {}, T: (k) => k, loginOf: () => 'in', reportsDir: path.join(dir, 'r'),
    projects: () => [], tabState: () => 'ready', type: () => {} }); h.devices(); return { h, link: captured }; };
  const one = mk();
  one.link.devices = [{ pub: A, name: 'Peer', addedAt: 1, own: true, allowHandoff: false, allowAccounts: false, allowRemoteDesktop: true, shareClipboard: true }];
  one.link.secrets = { [A]: 'ee'.repeat(32) };
  one.link.setShareClipboard(A, false);
  one.h.destroy();
  const two = mk();
  const d2 = two.link.devices.find((d) => d.pub === A);
  assert.equal(d2.shareClipboard, false, 'restart: clipboard still off');
  assert.equal(d2.allowRemoteDesktop, true, 'restart: remote desktop switch kept');
  two.h.destroy();
  fs.rmSync(path.join(dir, "link", "own.bin"), { force: true });   // keys.bin alone still carries the restriction
  const three = mk();
  assert.equal(three.link.devices.find((d) => d.pub === A)?.shareClipboard, false, 'own.bin gone: keys.bin keeps it');
  three.h.destroy();
});

test('host: an oversize outgoing clip is audited as clip-skipped dir=out, rate limited', async () => {
  const h = hostH({ createInput: true }); await h.start();
  assert.ok(h.audits.every((a) => a.ev !== 'clip-skipped'));
  h.outSkip(R.MAX_CLIP_TEXT_BYTES + 5); h.outSkip(R.MAX_CLIP_TEXT_BYTES + 6);
  const a = h.audits.filter((x) => x.ev === 'clip-skipped' && x.dir === 'out');
  assert.equal(a.length, 1, 'second skip inside the window is not audited');
  assert.equal(a[0].bytes, R.MAX_CLIP_TEXT_BYTES + 5);
});

// A3: the media socket closing must not be logged as 'offline' when the viewer disconnected on purpose
{
  const mk = (online) => {
    const audits = []; const hostStreams = [];
    const link = new EventEmitter(); link.rdEnd = (id, reason) => link.emit('rd-end', { id, role: 'host', reason }); link.conns = new Map(online ? [[A, {}]] : []);
    class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {} }); } setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() {} }
    const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), desktopCapturer: { getSources: async () => [{ id: 's', display_id: '1' }] }, screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, size: { width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }) } };
    createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => ({}), audit: (ev, f) => audits.push({ ev, ...f }), closeGraceMs: 20,
      hostStream: async (o) => { hostStreams.push(o); return { server: 'ab'.repeat(32), token: 'cd'.repeat(32), close() {} }; }, input: { onInputEvent() {}, onClipboard() {}, stop() {} } });
    link.emit('rd-open', { device: { pub: A, name: 'Peer' }, id: 'o1', want: { input: true, clip: true }, accept: () => true, deny() {} });
    return { link, audits, hostStreams };
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  test('host: viewer disconnect (socket close then rd-end user) is audited as user, not offline', async () => {
    const h = mk(true); await wait(5); h.hostStreams[0].onClose(); h.link.rdEnd('o1', 'user'); await wait(60);
    assert.deepEqual(h.audits.filter((a) => a.ev === 'end').map((a) => a.reason), ['user']);
  });
  test('host: socket closed with the peer link gone is audited as offline', async () => {
    const h = mk(false); await wait(5); h.hostStreams[0].onClose(); await wait(60);
    assert.deepEqual(h.audits.filter((a) => a.ev === 'end').map((a) => a.reason), ['offline']);
  });
  test('host: socket closed while the peer link is still up is an error, not offline', async () => {
    const h = mk(true); await wait(5); h.hostStreams[0].onClose(); await wait(60);
    assert.deepEqual(h.audits.filter((a) => a.ev === 'end').map((a) => a.reason), ['error']);
  });
}

test('host refusal (clip false) survives validateMessage and reaches the viewer as clip off', async () => {
  const C = require('../src/link-core.js');
  const base = { t: 'rd-accept', id: 'i1', server: 'ab'.repeat(32), token: 'cd'.repeat(32), os: 'darwin', displays: [] };
  const refused = C.validateMessage({ ...base, clip: false });
  assert.equal(refused.clip, false, 'the validator keeps the host refusal');
  assert.equal(C.validateMessage(base).clip, true, 'absent clip stays granted (older hosts)');
  assert.equal(C.validateMessage({ ...base, clip: true }).clip, true);
  // the same derivation link.js and createViewer apply to the validated message
  const accept = { clip: refused.clip !== false };
  const e = viewerEnv();
  const v = await openViewer({ stream: e.stream, electron: e.electron, title: 't', clip: accept.clip });
  const ready = e.sentToRenderer.find((a) => a[0] === 'rd:view-ready');
  assert.deepEqual(ready[1], { clip: false, clipAvail: false, strings: {} });
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(e.polls(), 0, 'no clipboard watcher');
  v.close();
});

test('viewer: a loadFile rejection closes the viewer (watcher, listeners, stream, window)', async () => {
  const e = viewerEnv(); let closedStream = 0; let destroyed = 0; let onClosed = 0;
  e.electron.BrowserWindow = class extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 7, send() {} }); }
    loadFile() { return Promise.reject(new Error('load failed')); } isDestroyed() { return false; } destroy() { destroyed++; } };
  const stream = { ...e.stream, close() { closedStream++; } };
  await assert.rejects(openViewer({ stream, electron: e.electron, title: 't', clip: true, onClosed: () => onClosed++ }), /load failed/);
  assert.equal(closedStream, 1); assert.equal(destroyed, 1); assert.equal(onClosed, 1);
  assert.equal(e.handlers.size, 0, 'IPC listeners removed');
  const before = e.polls(); await new Promise((r) => setTimeout(r, 1200));
  assert.equal(e.polls(), before, 'clipboard poller stopped');
});

test('host: a session that ends while startCapture is pending leaves no capture and no clipboard poller', async () => {
  let release; let stops = 0; const ended = [];
  const h = hostH({ startCapture: () => new Promise((r) => { release = () => r({ stop() { stops++; } }); }) });
  h.link.on('rd-end', (e) => ended.push(e.reason));
  await new Promise((r) => setImmediate(r));
  const started = h.start();
  await new Promise((r) => setImmediate(r));
  h.link.rdEnd('i1', 'host-user');   // banner Disconnect / viewer close / revoke while capture is starting
  assert.ok(h.inputStops() >= 1, 'the input sink (clipboard poller) is stopped at once');
  release(); await started; await new Promise((r) => setImmediate(r));
  assert.equal(stops, 1, 'the late capture is stopped, not left running');
});

test('host: startCapture throwing ends the session and stops the clipboard poller', async () => {
  const h = hostH({ startCapture: async () => { throw new Error('no-screen'); } });
  const ends = []; h.link.on('rd-end', (e) => ends.push(e.reason));
  await new Promise((r) => setImmediate(r));
  const origErr = console.error; console.error = () => {};
  try { await h.start(); } finally { console.error = origErr; }
  assert.ok(ends.includes('capture-failed'));
  assert.ok(h.inputStops() >= 1);
  assert.equal(h.accepted() !== null, true);
});

test('viewer: an error shown stops the no-video watchdog, and a fatal page message ends the session', async () => {
  const e = viewerEnv(); const timeouts = []; let fatal = 0;
  const v = await openViewer({ stream: e.stream, electron: e.electron, title: 't', clip: false, noVideoMs: 50, onNoVideo: (s) => timeouts.push(s), onFatal: () => fatal++ });
  v.showError('host', 'capture failed');
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(timeouts, [], 'the watchdog must not fire after an error was shown');
  assert.equal(e.sentToRenderer.filter((a) => a[0] === 'rd:view-error').length, 1, 'the specific message is not overwritten');
  e.handlers.get('rd:view-fatal')({ sender: { id: 99 } }); assert.equal(fatal, 0, 'foreign senders are ignored');
  e.handlers.get('rd:view-fatal')({ sender: { id: 7 } }); assert.equal(fatal, 1);
  v.close();
});

test('viewer page reconfigures unless the decoder is configured', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'rd-viewer.js'), 'utf8');
  assert.match(src, /key === lastCfgKey && decoder\?\.state === 'configured'/);
});
