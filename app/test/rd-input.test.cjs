'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createInjector, mapKey, toGlobal, accessibilityTrusted } = require('../src/rd-input');
const { createClipSync } = require('../src/rd-clip');
const { FRAME, FrameReader, InputLimiter } = require('../src/rd-core');

function fakeNative() {
  const calls = [];
  const rec = (n) => (...a) => calls.push([n, ...a]);
  return { calls, move: rec('move'), button: rec('button'), wheel: rec('wheel'), key: rec('key'), text: rec('text'), setFlags: rec('setFlags'), trusted: (p) => (calls.push(['trusted', p]), true) };
}
const D = { x: 100, y: 50, w: 1001, h: 501 };

test('toGlobal maps 0..65535 onto the display, clamped', () => {
  assert.deepStrictEqual(toGlobal(0, 0, D), { x: 100, y: 50 });
  assert.deepStrictEqual(toGlobal(65535, 65535, D), { x: 1100, y: 550 });
  assert.deepStrictEqual(toGlobal(99999, -5, D), { x: 1100, y: 50 });
  const m = toGlobal(32767.5, 32767.5, D);
  assert.ok(Math.abs(m.x - 600) < 0.1 && Math.abs(m.y - 300) < 0.1);
});
test('move, drag and button events reach the native layer with global coords', () => {
  const n = fakeNative(); const inj = createInjector({ native: n, platform: 'darwin', getDisplay: () => D });
  inj.handle({ k: 'move', x: 65535, y: 0 });
  inj.handle({ k: 'button', down: true, b: 0 });
  inj.handle({ k: 'move', x: 0, y: 0 });
  inj.handle({ k: 'button', down: false, b: 0 });
  assert.deepStrictEqual(n.calls[0], ['move', 1100, 50, -1]);
  assert.deepStrictEqual(n.calls[1], ['button', 0, true, 1100, 50, 1]);
  assert.deepStrictEqual(n.calls[2], ['move', 100, 50, 0]); // drag while left is held
  assert.strictEqual(n.calls[3][2], false);
});
test('double click increments click count; invalid button is dropped', () => {
  const n = fakeNative(); const inj = createInjector({ native: n, platform: 'win32', getDisplay: () => D });
  inj.handle({ k: 'button', down: true, b: 0 }); inj.handle({ k: 'button', down: false, b: 0 });
  inj.handle({ k: 'button', down: true, b: 0 });
  assert.strictEqual(n.calls[2][5], 2);
  assert.strictEqual(inj.handle({ k: 'button', down: true, b: 9 }), false);
});
test('wheel is converted to lines with flipped vertical sign', () => {
  const n = fakeNative(); const inj = createInjector({ native: n, platform: 'darwin', getDisplay: () => D });
  inj.handle({ k: 'wheel', dx: 0, dy: 100 }); inj.handle({ k: 'wheel', dx: -40, dy: -1 });
  assert.deepStrictEqual(n.calls[0], ['wheel', 0, -3]);
  assert.deepStrictEqual(n.calls[1], ['wheel', -1, 1]);
});
test('key mapping per platform; unknown code dropped', () => {
  assert.deepStrictEqual(mapKey('darwin', 'KeyA'), { vk: 0, ext: false });
  assert.deepStrictEqual(mapKey('win32', 'KeyA'), { vk: 0x41, ext: false });
  assert.deepStrictEqual(mapKey('win32', 'ArrowLeft'), { vk: 0x25, ext: true });
  assert.deepStrictEqual(mapKey('win32', 'F5'), { vk: 0x74, ext: false });
  assert.deepStrictEqual(mapKey('darwin', 'Semicolon'), { vk: 41, ext: false });
  assert.strictEqual(mapKey('darwin', 'Nope'), null);
  assert.strictEqual(mapKey('linux', 'KeyA'), null);
  const n = fakeNative(); const inj = createInjector({ native: n, platform: 'darwin', getDisplay: () => D });
  assert.strictEqual(inj.handle({ k: 'key', down: true, code: 'Nope', mods: 0 }), false);
});
test('modifier tracking sets flags and releaseAll clears stuck state', () => {
  const n = fakeNative(); const inj = createInjector({ native: n, platform: 'darwin', getDisplay: () => D });
  inj.handle({ k: 'key', down: true, code: 'MetaLeft', mods: 8 });
  inj.handle({ k: 'key', down: true, code: 'KeyC', mods: 8 });
  assert.deepStrictEqual(n.calls.filter((c) => c[0] === 'setFlags'), [['setFlags', 8]]);
  inj.handle({ k: 'button', down: true, b: 2 });
  n.calls.length = 0; inj.releaseAll();
  assert.deepStrictEqual(n.calls[0], ['button', 2, false, 0, 0, 1]);
  assert.ok(n.calls.some((c) => c[0] === 'key' && c[2] === false), 'held keys are released');
  assert.deepStrictEqual(n.calls[n.calls.length - 1], ['setFlags', 0]);
});
test('unicode text (Turkish) is passed through intact', () => {
  const n = fakeNative(); const inj = createInjector({ native: n, platform: 'win32', getDisplay: () => D });
  inj.handle({ k: 'text', text: 'ğüşiöçİı' });
  assert.deepStrictEqual(n.calls[0], ['text', 'ğüşiöçİı']);
});
test('rate limit, missing display and native throw never throw', () => {
  const n = fakeNative(); const lim = new InputLimiter(() => 0, 2);
  const inj = createInjector({ native: n, platform: 'darwin', getDisplay: () => D, limiter: lim });
  assert.ok(inj.handle({ k: 'move', x: 1, y: 1 })); assert.ok(inj.handle({ k: 'move', x: 1, y: 1 }));
  assert.strictEqual(inj.handle({ k: 'move', x: 1, y: 1 }), false);
  assert.strictEqual(createInjector({ native: n, getDisplay: () => null }).handle({ k: 'move', x: 1, y: 1 }), false);
  const bad = { ...fakeNative(), move() { throw new Error('x'); } };
  assert.strictEqual(createInjector({ native: bad, getDisplay: () => D }).handle({ k: 'move', x: 1, y: 1 }), false);
});
test('accessibilityTrusted', () => {
  const n = fakeNative();
  assert.strictEqual(accessibilityTrusted(n, true, 'darwin'), true);
  assert.deepStrictEqual(n.calls[0], ['trusted', true]);
  assert.strictEqual(accessibilityTrusted(null, false, 'darwin'), false);
  assert.strictEqual(accessibilityTrusted(null, false, 'win32'), true);
});

function clipHarness(initial = '') {
  const timers = []; let id = 0;
  const cb = { text: initial, writes: [], readText() { return this.text; }, writeText(t) { this.text = t; this.writes.push(t); } };
  const sent = [];
  const s = createClipSync({ clipboard: cb, send: (f) => sent.push(f), maxBytes: 16, setTimer: (fn) => { timers.push({ fn, id: ++id }); return id; }, clearTimer: (i) => { const k = timers.findIndex((t) => t.id === i); if (k >= 0) timers.splice(k, 1); } });
  const run = () => { const t = timers.shift(); if (t) t.fn(); };
  const payloads = () => sent.map((f) => { const fr = new FrameReader().push(f)[0]; return [fr.type, fr.payload.toString()]; });
  return { cb, s, run, sent, payloads, timers };
}
test('clipboard: baseline not sent; change is debounced then sent once', () => {
  const h = clipHarness('old'); h.s.start();
  h.run(); assert.strictEqual(h.sent.length, 0);
  h.cb.text = 'new'; h.run(); // poll notices, schedules debounce
  assert.strictEqual(h.sent.length, 0);
  h.run(); // debounce fires
  assert.deepStrictEqual(h.payloads(), [[FRAME.CLIP, 'new']]);
  h.run(); h.run(); assert.strictEqual(h.sent.length, 1);
});
test('clipboard: received text is written and never echoed back', () => {
  const h = clipHarness('a'); h.s.start();
  assert.strictEqual(h.s.receive(Buffer.from('from peer')), true);
  assert.deepStrictEqual(h.cb.writes, ['from peer']);
  for (let i = 0; i < 6; i++) h.run();
  assert.strictEqual(h.sent.length, 0);
  assert.strictEqual(h.s.receive(Buffer.from('from peer')), false); // identical: no rewrite
});
test('clipboard: oversize outgoing and incoming are refused', () => {
  const h = clipHarness(''); h.s.start();
  h.cb.text = 'x'.repeat(17); for (let i = 0; i < 4; i++) h.run();
  assert.strictEqual(h.sent.length, 0);
  assert.strictEqual(h.s.receive(Buffer.alloc(17, 65)), false);
  assert.strictEqual(h.s.receive(Buffer.alloc(0)), false);
  assert.strictEqual(h.cb.writes.length, 0);
});
test('clipboard: stop cancels timers', () => {
  const h = clipHarness('a'); h.s.start(); h.s.stop(); assert.strictEqual(h.timers.length, 0);
});

test('mapShortcutEvent swaps Cmd and Ctrl across macOS and other platforms', () => {
  const { mapShortcutEvent } = require('../src/rd-session');
  const mac = { k: 'key', down: true, code: 'KeyC', mods: 8 };
  assert.deepStrictEqual(mapShortcutEvent(mac, 'darwin', 'win32'), { k: 'key', down: true, code: 'KeyC', mods: 2 });
  assert.strictEqual(mapShortcutEvent({ k: 'key', down: true, code: 'MetaLeft', mods: 8 }, 'darwin', 'win32').code, 'ControlLeft');
  assert.deepStrictEqual(mapShortcutEvent({ k: 'key', down: true, code: 'KeyV', mods: 3 }, 'win32', 'darwin'), { k: 'key', down: true, code: 'KeyV', mods: 9 });
  assert.strictEqual(mapShortcutEvent({ k: 'key', down: true, code: 'ControlLeft', mods: 2 }, 'win32', 'darwin').code, 'MetaLeft');
  const same = { k: 'key', down: true, code: 'KeyC', mods: 8 };
  assert.strictEqual(mapShortcutEvent(same, 'darwin', 'darwin'), same);
  assert.strictEqual(mapShortcutEvent(same, 'linux', 'win32'), same);
});

test('createHostInput injects mapped input, mirrors the clipboard both ways and releases on stop', () => {
  const { createHostInput } = require('../src/rd-session');
  const calls = [], sent = [];
  const native = { move() {}, button() {}, wheel() {}, text() {}, setFlags: (m) => calls.push(['flags', m]), key: (...a) => calls.push(['key', ...a]) };
  let clipText = 'start';
  const clipboard = { readText: () => clipText, writeText: (t) => { clipText = t; } };
  const electron = { clipboard, screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 100, height: 100 } }) } };
  const h = createHostInput({ electron, stream: { send: (t, p) => sent.push([t, p.toString()]) }, native, clipboard, viewerOs: process.platform === 'darwin' ? 'win32' : 'darwin' });
  h.onInputEvent({ k: 'key', down: true, code: 'KeyC', mods: 8 });
  assert.ok(calls.some((c) => c[0] === 'key'));
  h.onClipboard('from viewer');
  assert.strictEqual(clipText, 'from viewer');
  h.stop();
  assert.deepStrictEqual(calls[calls.length - 1], ['flags', 0]);
});

test('createClipSync copes with an async readText (Promise) and never sends a non-string', async () => {
  let text = 'old'; const sent = []; const timers = [];
  const cb = { readText: () => Promise.resolve(text), writeText: (v) => { text = v; } };
  const c = createClipSync({ clipboard: cb, sendText: (t) => sent.push(t), debounceMs: 0, pollMs: 1, setTimer: (fn, ms) => { const h = setTimeout(fn, ms); timers.push(h); return h; } });
  c.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepStrictEqual(sent, [], 'the baseline is not sent');
  text = 'new value';
  await new Promise((r) => setTimeout(r, 60));
  c.stop();
  assert.deepStrictEqual(sent, ['new value']);
  const bad = createClipSync({ clipboard: { readText: () => ({}) }, sendText: (t) => sent.push(t) });
  assert.doesNotThrow(() => { bad.start(); bad.stop(); });
});

test('SendInput failures are logged once per window with the elevated-foreground hint; old builds (undefined) stay silent', () => {
  const logs = [];
  const native = { ...fakeNative(), move: () => 5, foregroundElevated: () => true };
  const inj = createInjector({ native, platform: 'win32', getDisplay: () => ({ x: 0, y: 0, w: 100, h: 100 }), log: (ev, f) => logs.push([ev, f]), limiter: { take: () => true } });
  inj.handle({ k: 'move', x: 1, y: 1 }); inj.handle({ k: 'move', x: 2, y: 2 });
  assert.deepStrictEqual(logs.filter((l) => l[0] === 'input-failed'), [['input-failed', { what: 'move', err: 5, elevatedForeground: true }]]);
  const quiet = [];
  const old = createInjector({ native: { move() {}, button() {}, wheel() {}, key() {}, text() {}, setFlags() {} }, platform: 'win32', getDisplay: () => ({ x: 0, y: 0, w: 100, h: 100 }), log: (ev) => quiet.push(ev), limiter: { take: () => true } });
  old.handle({ k: 'move', x: 1, y: 1 });
  assert.strictEqual(quiet.filter((e) => e === 'input-failed').length, 0);
});

test('a button-down with an elevated foreground window logs input-maybe-blocked even when SendInput succeeded (UIPI), throttled', () => {
  const logs = [];
  const native = { move() { return 0; }, button() { return 0; }, wheel() {}, key() {}, text() {}, setFlags() {}, foregroundElevated: () => true };
  const inj = createInjector({ native, platform: 'win32', getDisplay: () => ({ x: 0, y: 0, w: 100, h: 100 }), log: (ev, f) => logs.push([ev, f]), limiter: { take: () => true } });
  inj.handle({ k: 'move', x: 1, y: 1 });
  inj.handle({ k: 'button', b: 0, down: true }); inj.handle({ k: 'button', b: 0, down: false }); inj.handle({ k: 'button', b: 0, down: true });
  assert.deepStrictEqual(logs.filter((l) => l[0] === 'input-maybe-blocked'), [['input-maybe-blocked', { what: 'button', elevatedForeground: true }]]);
});
