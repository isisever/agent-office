'use strict';
// Round 3 remote-desktop fixes: host busy guard, printable text events, idle frame repeat, clipboard cap.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../src/rd-core.js');
const { createHost } = require('../src/rd-host.js');
const { createClipSync } = require('../src/rd-clip.js');
const { createKeyFilter } = require('../renderer/rd-keys.js');

const A = 'aa'.repeat(32);

function harness() {
  const audits = []; const frames = []; const hostStreams = []; let closed = 0;
  class Win extends EventEmitter { constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { id: 1, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} loadFile() { return Promise.resolve(); } showInactive() {} destroy() {} }
  const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), desktopCapturer: { getSources: async () => [{ id: 's', display_id: '1' }] },
    screen: { getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, size: { width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 100 } }) } };
  const link = new EventEmitter(); link.rdEnd = (id, reason) => link.emit('rd-end', { id, role: 'host', reason });
  const clips = [];
  createHost({ link, electron, userData: os.tmpdir(), t: (k) => k, setTrayItem() {}, openSetup() {}, perms: () => ({ screen: 'granted', accessibility: true }), dht: () => ({}), audit: (ev, f) => audits.push({ ev, ...f }),
    hostStream: async ({ onSession }) => { hostStreams.push(onSession); return { server: 'ab'.repeat(32), token: 'cd'.repeat(32), close() { closed++; } }; },
    input: { onInputEvent() {}, onClipboard: (t) => clips.push(t), stop() {} } });
  return { link, audits, frames, hostStreams, clips, closed: () => closed, electron,
    open: (id) => { const r = { accepted: 0, denied: [] }; link.emit('rd-open', { device: { pub: A, name: 'Peer' }, id, want: { input: true, clip: true }, accept: () => { r.accepted++; return true; }, deny: (x) => r.denied.push(x) }); return r; } };
}
const tick = () => new Promise((r) => setImmediate(r));

test('host: a second rd-open while live (or still opening) is denied busy, audited, and the live session survives', async () => {
  const h = harness();
  const first = h.open('i1'); const racing = h.open('i2');   // i2 arrives while i1 is still preparing its stream
  await tick(); await tick();
  assert.equal(first.accepted, 1); assert.deepEqual(racing.denied, ['busy']);
  const second = h.open('i3'); await tick();
  assert.deepEqual(second.denied, ['busy']); assert.equal(second.accepted, 0);
  const denies = h.audits.filter((a) => a.ev === 'deny');
  assert.deepEqual(denies.map((d) => [d.id, d.reason]), [['i2', 'busy'], ['i3', 'busy']]);
  assert.equal(h.hostStreams.length, 1, 'no second stream was started');
  assert.equal(h.closed(), 0, 'live session not torn down by the refusal');
  assert.equal(h.audits.filter((a) => a.ev === 'start').length, 1);
  h.link.rdEnd('i1', 'host-user');   // the original is still the one that ends, with its own end audit
  assert.equal(h.audits.filter((a) => a.ev === 'end' && a.id === 'i1').length, 1); assert.equal(h.closed(), 1);
  const again = h.open('i4'); await tick(); await tick(); assert.equal(again.accepted, 1);   // slot is free after the end
});

test('viewer keys: printable characters are text events regardless of the host layout; shortcuts stay key codes', () => {
  const out = []; const f = createKeyFilter((e) => out.push(e));
  f.down({ key: 'i', code: 'KeyI' }); f.up({ key: 'i', code: 'KeyI' });
  f.down({ key: 'I', code: 'KeyI', shiftKey: true }); f.up({ key: 'I', code: 'KeyI', shiftKey: true });
  f.down({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' }); f.up({ key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, getModifierState: () => true });
  f.down({ key: 'c', code: 'KeyC', ctrlKey: true }); f.up({ key: 'c', code: 'KeyC', ctrlKey: true });
  f.down({ key: 'Enter', code: 'Enter' }); f.up({ key: 'Enter', code: 'Enter' });
  assert.deepEqual(out.filter((e) => e.k === 'text').map((e) => e.text), ['i', 'I', '@']);
  assert.deepEqual(out.filter((e) => e.k === 'key').map((e) => e.code + (e.down ? '+' : '-')), ['KeyC+', 'KeyC-', 'Enter+', 'Enter-']);
});

test('capture: idle repeat is wired (1 s default) and the encoder choice is logged', () => {
  assert.equal(R.IDLE_REPEAT_MS, 1000);
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'rd-capture.js'), 'utf8');
  assert.match(src, /setInterval\(/); assert.match(src, /idleMs/); assert.match(src, /rd capture encoder:/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'rd-host.js'), 'utf8'), /idleMs: R\.IDLE_REPEAT_MS/);
});

test('clipboard: text over 256 KB is skipped on every side without throwing', async () => {
  assert.equal(R.MAX_CLIP_TEXT_BYTES, 256 * 1024);
  const big = 'M'.repeat(1.2 * 1024 * 1024); const sent = []; const skipped = []; const written = [];
  let value = 'before';
  const sync = createClipSync({ clipboard: { readText: () => value, writeText: (t) => written.push(t) }, sendText: (t) => sent.push(t), onSkip: (n, m) => skipped.push([n, m]), debounceMs: 1, pollMs: 5 });
  sync.start(); value = big;
  await new Promise((r) => setTimeout(r, 60)); sync.stop();
  assert.equal(sent.length, 0); assert.equal(skipped.length >= 1, true); assert.deepEqual(skipped[0], [big.length, 256 * 1024]);
  assert.equal(sync.receive(Buffer.from(big)), false); assert.equal(written.length, 0);
  // the host wrapper audits and drops oversize incoming text
  const h = harness(); h.open('c1'); await tick(); await tick();
  const handlers = []; const raw = { send() {}, onFrame: (fn) => handlers.push(fn), close() {} };
  await h.hostStreams[0](raw); await tick();
  const clipFrame = (text) => ({ type: R.FRAME.CLIP, payload: Buffer.from(text) });
  handlers[0](clipFrame(big)); await new Promise((r) => setTimeout(r, 300)); handlers[0](clipFrame('small'));
  assert.deepEqual(h.clips, ['small'], 'oversize dropped, normal text still applied');
  const skip = h.audits.find((a) => a.ev === 'clip-skipped');
  assert.equal(skip.bytes, big.length); assert.equal(skip.max, 256 * 1024); assert.equal(skip.dir, 'in');
});
