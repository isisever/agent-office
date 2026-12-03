'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createKeyframeGate } = require('../renderer/rd-pointer.js');
const R = require('../src/rd-core');
const { Duplex } = require('streamx');
const { frameWriter } = require('../src/rd-stream');

const APP = path.join(__dirname, '..');

test('keyframe gate: first request is immediate, retries back off exponentially, got() resets', () => {
  let t = 1000; const g = createKeyframeGate(() => t, 500, 4000, 0);
  assert.equal(g.request(), true);
  t += 499; assert.equal(g.request(), false);
  t += 1; assert.equal(g.request(), true);        // 500 ms after the first
  t += 999; assert.equal(g.request(), false);     // next wait is 1000 ms
  t += 1; assert.equal(g.request(), true);
  t += 2000; assert.equal(g.request(), true);     // 2000 ms wait
  t += 3999; assert.equal(g.request(), false);    // capped at 4000 ms
  t += 1; assert.equal(g.request(), true);
  g.got(); assert.equal(g.isWaiting(), false);
  assert.equal(g.request(), true);                // a fresh wait starts at the base again
  t += 500; assert.equal(g.request(), true);
});

test('keyframe gate: a burst of delta chunks while waiting produces few requests, not one per chunk', () => {
  let t = 0; const g = createKeyframeGate(() => t, 750, 6000); let sent = 0;
  for (let i = 0; i < 60; i++) { t += 16; if (g.request()) sent++; }   // about 1 s of 60 fps deltas
  assert.equal(sent, 2);
});

test('send governor: sends while the queue is small, drops deltas when behind, always sends keyframes', () => {
  const g = R.createSendGovernor(1000);
  assert.deepEqual(g.decide(false, 10), { send: true, wantKey: false });
  assert.deepEqual(g.decide(false, 5000), { send: false, wantKey: false });   // over the limit: drop, and no keyframe request while the queue is still full
  assert.deepEqual(g.decide(false, 5000), { send: false, wantKey: false });   // queue still full: do not pile a keyframe on it
  assert.deepEqual(g.decide(false, 10), { send: false, wantKey: true });      // drained, but the chain is broken: wait for a key
  assert.deepEqual(g.decide(true, 10), { send: true, wantKey: false });       // keyframe heals
  assert.equal(g.isWaiting(), false);
  assert.deepEqual(g.decide(false, 10), { send: true, wantKey: false });
  const s = g.takeStats(); assert.equal(s.dropped, 3); assert.equal(s.queuedMax, 5000);
  assert.equal(g.takeStats().dropped, 0);
});

test('wiring: host uses the governor and logs send-stats, capture logs capture-stats and re-encodes on demand, viewer uses the gate', () => {
  const host = fs.readFileSync(path.join(APP, 'src', 'rd-host.js'), 'utf8');
  assert.match(host, /createSendGovernor\(\)/);
  assert.match(host, /'send-stats'/);
  assert.match(host, /stream\.queued\(\)/);
  const stream = fs.readFileSync(path.join(APP, 'src', 'rd-stream.js'), 'utf8');
  assert.match(stream, /queued: fw\.queued|send: fw\.send, queued: fw\.queued/);
  const cap = fs.readFileSync(path.join(APP, 'renderer', 'rd-capture.js'), 'utf8');
  assert.match(cap, /'capture-stats'/);
  assert.match(cap, /reencode\?\.\(true\)/);
  const view = fs.readFileSync(path.join(APP, 'renderer', 'rd-viewer.js'), 'utf8');
  assert.match(view, /createKeyframeGate\(\)/);
  assert.doesNotMatch(view, /lastKfReq/);
});

test('keyframe gate: no second request within the hold-off after a keyframe arrived, reset() bypasses it', () => {
  let t = 0; const g = createKeyframeGate(() => t, 500, 4000, 1000);
  assert.equal(g.request(), true); t += 100; g.got();
  assert.equal(g.request(), false);           // decode-queue drop right after the keyframe
  t += 900; assert.equal(g.request(), false);
  t += 100; assert.equal(g.request(), true);  // hold-off over
  g.got(); g.reset(); assert.equal(g.request(), true);   // new decoder: immediate
});

test('send governor: markBroken waits for a keyframe', () => {
  const g = R.createSendGovernor(1000); g.markBroken();
  assert.deepEqual(g.decide(false, 0), { send: false, wantKey: true });
  assert.deepEqual(g.decide(true, 0), { send: true, wantKey: false });
});

test('frameWriter counts queued bytes on a real streamx Duplex and drains', async () => {
  const cbs = [];
  const sock = new Duplex({ write(data, cb) { cbs.push(cb); } });   // slow peer: nothing is flushed until we say so
  const w = frameWriter(sock);
  assert.equal(w.queued(), 0);
  w.send(R.FRAME.VIDEO_CHUNK, Buffer.alloc(1000)); w.send(R.FRAME.VIDEO_CHUNK, Buffer.alloc(500));
  assert.ok(w.queued() >= 1500, `queued ${w.queued()}`);
  for (let i = 0; i < 20 && w.queued() > 0; i++) { while (cbs.length) cbs.shift()(); await new Promise((r) => setImmediate(r)); }
  assert.equal(w.queued(), 0);
  sock.destroy();
});

test('host: a failed send marks the governor broken and a still screen does not log stats', () => {
  const host = fs.readFileSync(path.join(APP, 'src', 'rd-host.js'), 'utf8');
  assert.match(host, /catch \{ gov\.markBroken\(\); requestKey\(\);/);
  assert.match(host, /sentChunks > 4/);
  const cap = fs.readFileSync(path.join(APP, 'renderer', 'rd-capture.js'), 'utf8');
  assert.match(cap, /t - lastImmediateKey >= 1000/);
});
