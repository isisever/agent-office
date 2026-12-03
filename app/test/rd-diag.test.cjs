'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { debugLogger, createConfigReplay, createVideoWatchdog } = require('../src/rd-diag');

test('config replay: a config that arrives before the page is ready is replayed once on page-ready', () => {
  const sent = [];
  const r = createConfigReplay((c) => sent.push(c));
  r.onConfig({ codec: 'avc1', w: 1, h: 2 });
  assert.equal(sent.length, 0);
  r.pageReady();
  assert.deepEqual(sent, [{ codec: 'avc1', w: 1, h: 2 }]);
  r.onConfig({ codec: 'avc1', w: 3, h: 4 });
  assert.equal(sent.length, 2, 'later configs go straight through');
  assert.equal(r.last().w, 3);
});

test('config replay: page-ready without a config sends nothing', () => {
  const sent = [];
  const r = createConfigReplay((c) => sent.push(c));
  r.pageReady();
  assert.equal(sent.length, 0);
});

function fakeTimers() {
  const t = { fn: null, cleared: false };
  return { t, setT: (fn) => { t.fn = fn; return { unref() {} }; }, clearT: () => { t.cleared = true; } };
}

test('watchdog: fires with no-config when nothing arrives', () => {
  const f = fakeTimers(); const got = [];
  createVideoWatchdog({ onTimeout: (s) => got.push(s), setT: f.setT, clearT: f.clearT });
  f.t.fn();
  assert.deepEqual(got, ['no-config']);
});

test('watchdog: fires with no-frame once a config was seen', () => {
  const f = fakeTimers(); const got = [];
  const w = createVideoWatchdog({ onTimeout: (s) => got.push(s), setT: f.setT, clearT: f.clearT });
  w.noteConfig(); f.t.fn();
  assert.deepEqual(got, ['no-frame']);
  assert.equal(w.finished, true);
});

test('watchdog: done() cancels it', () => {
  const f = fakeTimers(); const got = [];
  const w = createVideoWatchdog({ onTimeout: (s) => got.push(s), setT: f.setT, clearT: f.clearT });
  w.done(); f.t.fn();
  assert.equal(f.t.cleared, true);
  assert.deepEqual(got, []);
});

test('debug log: lines are appended and the file rotates to .1 at the size cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-diag-'));
  const log = debugLogger(dir, 200);
  log('host', 'one', { a: 1 });
  assert.match(fs.readFileSync(path.join(dir, 'rd-debug.log'), 'utf8'), / host one \{"a":1\}\n$/);
  for (let i = 0; i < 6; i++) log('host', 'fill', { pad: 'x'.repeat(50) });
  assert.ok(fs.existsSync(path.join(dir, 'rd-debug.log.1')), 'rotated');
  assert.ok(fs.statSync(path.join(dir, 'rd-debug.log')).size < 400);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('debug log: never throws on an unwritable directory', () => {
  const log = debugLogger('/dev/null/nope');
  assert.doesNotThrow(() => log('viewer', 'x'));
});
