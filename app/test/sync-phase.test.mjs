// The pure phase -> label model behind the handoff chip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { phaseOf } from '../src/sync-phase.mjs';

const MB = 1024 * 1024;
const job = (o) => ({ machine: 'PC', phase: 'asking', bytesDone: 0, bytesTotal: 52 * MB, currentFile: '', startedAt: 1000, finishedAt: 0, ok: null, error: '', ...o });

test('waiting for accept carries the hint and the elapsed time', () => {
  const v = phaseOf(job({}), 96_000);
  assert.equal(v.phase, 'asking');
  assert.equal(v.accept, true);
  assert.equal(v.elapsed, '1:35');
});

test('sending tells sessions from code and reports percent and MB', () => {
  assert.equal(phaseOf(job({ phase: 'sending', currentFile: 'pack' }), 2000).phase, 'sessions');
  const v = phaseOf(job({ phase: 'sending', currentFile: 'bundle', bytesDone: 18 * MB }), 2000);
  assert.deepEqual([v.phase, v.vars.pct, v.vars.done, v.vars.total, v.accept], ['code', 34, '18', '52', false]);
});

test('finished jobs stop the clock and report the outcome', () => {
  const failed = phaseOf(job({ finishedAt: 4000, ok: false, error: 'declined' }), 999_000);
  assert.deepEqual([failed.phase, failed.vars.reason, failed.elapsed], ['failed', 'declined', '0:03']);
  assert.equal(phaseOf(job({ finishedAt: 4000, ok: true }), 5000).phase, 'done');
  assert.equal(phaseOf(job({ finishedAt: 4000, ok: false, unknown: true }), 5000).phase, 'unknown');
  assert.equal(phaseOf(job({ phase: 'applying' }), 2000).phase, 'applying');
  assert.equal(phaseOf(job({ phase: 'preparing' }), 2000).phase, 'preparing');
});

test('every running phase has a label in both languages', () => {
  for (const lang of ['en', 'tr']) {
    const { sync } = JSON.parse(readFileSync(new URL(`../locales/${lang}.json`, import.meta.url), 'utf8'));
    for (const p of ['preparing', 'asking', 'sessions', 'code', 'applying']) {
      assert.ok(sync.phase[p] && sync.short[p], `${lang} ${p}`);
    }
    assert.ok(sync.acceptHint);
  }
});
