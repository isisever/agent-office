'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { findFrameHit, captionButtonAt, createFrameTracker } = require('../src/rd-own-frame');
const { createInjector } = require('../src/rd-input');
const { runWatchdog } = require('../src/main-watchdog');

const F = { id: 1, focused: true, scale: 1, bounds: { x: 100, y: 100, width: 800, height: 600 }, content: { x: 108, y: 132, width: 784, height: 560 } };
const D = { x: 0, y: 0, w: 1001, h: 1001 };

test('frame hit: caption and border hit, content and outside miss', () => {
  assert.equal(findFrameHit(300, 110, [F]), F);
  assert.equal(findFrameHit(102, 400, [F]), F);
  assert.equal(findFrameHit(300, 400, [F]), null);
  assert.equal(findFrameHit(50, 50, [F]), null);
});

test('caption buttons map by x from the right edge', () => {
  assert.equal(captionButtonAt(890, 110, F), 'close');
  assert.equal(captionButtonAt(850, 110, F), 'maximize');
  assert.equal(captionButtonAt(800, 110, F), 'minimize');
  assert.equal(captionButtonAt(700, 110, F), null);
  assert.equal(captionButtonAt(890, 200, F), null);
});

test('scaled frame widens the zone', () => {
  const g = { ...F, scale: 2, bounds: { x: 0, y: 0, width: 1600, height: 1200 }, content: { x: 16, y: 64, width: 1568, height: 1120 } };
  assert.equal(captionButtonAt(1550, 10, g), 'close');
  assert.equal(captionButtonAt(1450, 10, g), 'maximize');
  assert.equal(captionButtonAt(1350, 10, g), 'minimize');
});

test('tracker: up on same button acts, elsewhere clicks, content passes through', () => {
  const t = createFrameTracker();
  assert.equal(t.down(300, 400, [F]).hold, false);
  assert.equal(t.up(300, 400, [F]).release, true);
  assert.equal(t.down(800, 110, [F]).hold, true);
  assert.deepEqual(t.up(805, 112, [F]), { release: false, ownFrame: true, id: 1, action: 'minimize' });
  t.down(800, 110, [F]);
  assert.equal(t.up(300, 110, [F]).action, 'click');
  t.down(300, 110, [F]);
  assert.equal(t.up(300, 130, [F]).action, 'click');
});

function rig() {
  const calls = [], acts = [], logs = [];
  const native = { move() {}, button: (b, d) => calls.push([b, d]), wheel() {}, key() {}, text() {} };
  const inj = createInjector({ native, platform: 'win32', getDisplay: () => D, log: (e, f) => logs.push([e, f]),
    ownFrame: { frames: () => [F], act: (id, a) => acts.push([id, a]) } });
  const at = (x, y) => inj.handle({ k: 'move', x: Math.round(x / 1000 * 65535), y: Math.round(y / 1000 * 65535) });
  return { calls, acts, logs, inj, at };
}

test('injector: minimize click is never injected, acts on the window', () => {
  const r = rig(); r.at(800, 110);
  r.inj.handle({ k: 'button', b: 0, down: true });
  assert.equal(r.calls.length, 0);
  r.inj.handle({ k: 'button', b: 0, down: false });
  assert.deepEqual(r.acts, [[1, 'minimize']]);
  assert.equal(r.calls.length, 0);
  assert.deepEqual(r.logs.map((l) => l[1].action), ['hold', 'minimize']);
});

test('injector: caption drag becomes down+up together; content click is normal', () => {
  const r = rig(); r.at(300, 110);
  r.inj.handle({ k: 'button', b: 0, down: true });
  r.at(500, 300);
  r.inj.handle({ k: 'button', b: 0, down: false });
  assert.deepEqual(r.calls, [[0, true], [0, false]]);
  const c = rig(); c.at(300, 400);
  c.inj.handle({ k: 'button', b: 0, down: true });
  assert.deepEqual(c.calls, [[0, true]]);
  assert.equal(c.logs[0][1].ownFrame, false);
});

test('watchdog: stall then resume are logged', () => {
  const logs = []; let t = 0, tick, beat;
  runWatchdog({ log: (e, f) => logs.push([e, f]), now: () => t, setTimer: (fn) => { tick = fn; return 0; }, onBeat: (cb) => { beat = cb; } });
  t = 2000; tick(); assert.equal(logs.length, 0);
  t = 4500; tick(); t = 5500; tick();
  assert.deepEqual(logs.map((l) => l[0]), ['main-loop-stall']);
  t = 8000; beat(t);
  assert.deepEqual(logs[1], ['main-loop-resume', { stalledMs: 8000 }]);
});

test('menu bar below the caption row is not a caption button', () => {
  const m = { ...F, content: { x: 108, y: 160, width: 784, height: 532 } };   // menu bar between y=132 and y=160
  assert.equal(captionButtonAt(890, 100 + 40, m), null);
  assert.equal(captionButtonAt(890, 110, m), 'close');
});

test('injector: right and middle clicks on our frame are dropped, elsewhere injected', () => {
  const r = rig(); r.at(300, 110);
  r.inj.handle({ k: 'button', b: 2, down: true });
  r.inj.handle({ k: 'button', b: 1, down: false });
  assert.equal(r.calls.length, 0);
  assert.deepEqual(r.logs.map((l) => [l[1].ownFrame, l[1].action]), [[true, 'drop'], [true, 'drop']]);
  r.at(300, 400);
  r.inj.handle({ k: 'button', b: 2, down: true });
  assert.deepEqual(r.calls, [[2, true]]);
});

test('ownFrameProvider: visible non-minimized windows count, focus is only reported', () => {
  const { ownFrameProvider } = require('../src/rd-session');
  const mk = (id, o) => ({ id, isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }), getContentBounds: () => ({ x: 4, y: 30, width: 92, height: 66 }), ...o });
  const wins = [mk(1), mk(2, { isFocused: () => false }), mk(3, { isVisible: () => false }), mk(4, { isMinimized: () => true })];
  const electron = { BrowserWindow: { getAllWindows: () => wins }, screen: { dipToScreenRect: (_w, r) => r } };
  assert.deepEqual(ownFrameProvider(electron).frames().map((f) => [f.id, f.focused]), [[1, true], [2, false]]);
});

test('injector: unfocused window, left down on the minimize button -> no raw down, paired click on up, no direct action', () => {
  const calls = [], acts = [];
  const native = { move() {}, button: (b, d) => calls.push([b, d]), wheel() {}, key() {}, text() {} };
  const inj = createInjector({ native, platform: 'win32', getDisplay: () => D, ownFrame: { frames: () => [{ ...F, focused: false }], act: (...a) => acts.push(a) } });
  inj.handle({ k: 'move', x: Math.round(800 / 1000 * 65535), y: Math.round(110 / 1000 * 65535) });
  inj.handle({ k: 'button', b: 0, down: true });
  assert.deepEqual(calls, []);
  inj.handle({ k: 'button', b: 0, down: false });
  assert.deepEqual(calls, [[0, true], [0, false]]);
  assert.deepEqual(acts, []);
  inj.handle({ k: 'button', b: 2, down: true });
  assert.equal(calls.length, 2);
});
