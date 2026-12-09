import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

// The renderer file is an ES module inside a CommonJS package, so it is loaded from a data URL.
const src = fs.readFileSync(new URL('../renderer/icloud-job-view.js', import.meta.url), 'utf8');
const { summaryText } = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);

const en = createRequire(import.meta.url)('../locales/en.json').icloud;
const t = (k, v = {}) => String(en[k.replace(/^icloud\./, '')]).replace(/\{(\w+)\}/g, (_m, x) => v[x]);

test('the backup summary says "19 backed up, 1 failed" and "waiting for iCloud upload"', () => {
  const base = { kind: 'backup', running: false, phase: 'finished', done: 19, failed: 1, pendingUpload: 0, total: 20 };
  assert.equal(summaryText(base, t), '19 backed up, 1 failed');
  assert.equal(summaryText({ ...base, phase: 'uploading', pendingUpload: 2 }, t), '19 backed up, 1 failed, waiting for iCloud upload');
  assert.equal(summaryText({ kind: 'restore', running: false, done: 7, waiting: 13, failed: 0, total: 20 }, t), 'Restored 7 of 20, 13 still downloading from the cloud folder');
});
