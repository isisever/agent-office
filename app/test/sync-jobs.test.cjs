'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSyncJobs, etaSeconds, speedOf, keyOf } = require('../src/sync-jobs.js');

const clock = () => { let t = 1000; return { now: () => t, tick: (ms) => { t += ms; } }; };

test('single-flight: a second start returns the running job', () => {
  const c = clock();
  const jobs = createSyncJobs({ now: c.now });
  const k = keyOf('pubA', 'p1');
  const a = jobs.start(k, { project: 'demo', machine: 'PC', direction: 'out' });
  const b = jobs.start(k, { project: 'demo', machine: 'PC', direction: 'out' });
  assert.equal(a.existing, false);
  assert.equal(b.existing, true);
  assert.equal(b.job.id, a.job.id);
  assert.equal(jobs.list().length, 1);
  assert.equal(jobs.start(keyOf('pubB', 'p1'), { project: 'demo', machine: 'Mac', direction: 'out' }).existing, false);   // other pair
  jobs.finish(k, { ok: true });
  assert.equal(jobs.start(k, { project: 'demo', machine: 'PC', direction: 'out' }).existing, false);   // free again after the end
});

test('progress accounting: real bytes, unknown totals stay null', () => {
  const c = clock();
  const jobs = createSyncJobs({ now: c.now });
  const k = keyOf('pubA', 'p1');
  jobs.start(k, { project: 'demo', machine: 'PC', direction: 'in' });
  c.tick(1000);
  let j = jobs.progress(k, { phase: 'receiving', bytesDone: 500, currentFile: 'session pack', filesDone: 0, filesTotal: 2 });
  assert.equal(j.bytesTotal, null);
  assert.equal(j.eta, null);
  c.tick(1000);
  j = jobs.progress(k, { bytesDone: 1500, bytesTotal: 4000 });
  assert.equal(j.speed, 750);   // 1500 B since the start sample over 2 s
  assert.equal(j.eta, 4);   // 2500 B left at 750 B/s, rounded up
  assert.equal(j.currentFile, 'session pack');
  j = jobs.finish(k, { ok: true });
  assert.equal(j.bytesDone, 4000);
  assert.equal(j.phase, 'done');
  assert.equal(jobs.progress(k, { bytesDone: 1 }), null);   // finished jobs take no more progress
});

test('ETA and speed math', () => {
  assert.equal(etaSeconds(0, 1000, 0), null);
  assert.equal(etaSeconds(0, null, 100), null);
  assert.equal(etaSeconds(250, 1000, 100), 8);   // 750 left at 100 B/s, rounded up
  assert.equal(etaSeconds(1000, 1000, 100), 0);
  assert.equal(speedOf([{ at: 0, bytes: 0 }], 10), 0);
  assert.equal(speedOf([{ at: 0, bytes: 0 }, { at: 2000, bytes: 4000 }], 2000), 2000);
  assert.equal(speedOf([{ at: 0, bytes: 0 }, { at: 20000, bytes: 4000 }], 20000), 0);   // old samples fall out of the window
});

test('cancel: only while cancellable, and fails closed after applying', () => {
  const c = clock();
  const jobs = createSyncJobs({ now: c.now });
  const k = keyOf('pubA', 'p1');
  let called = 0;
  const { job } = jobs.start(k, { project: 'demo', machine: 'PC', direction: 'out', cancel: () => { called++; } });
  assert.equal(job.cancellable, true);
  jobs.progress(k, { phase: 'applying' });
  assert.equal(jobs.cancel(job.id), false);
  jobs.progress(k, { phase: 'sending' });
  assert.equal(jobs.cancel(job.id), true);
  assert.equal(called, 1);
  assert.equal(jobs.cancel('nope'), false);
});
