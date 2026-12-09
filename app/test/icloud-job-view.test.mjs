import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

// The renderer file is an ES module inside a CommonJS package, so it is loaded from a data URL.
const src = fs.readFileSync(new URL('../renderer/icloud-job-view.js', import.meta.url), 'utf8');
const { orderItems, problemSummary, itemPct, itemStatusText, itemAdvice, isProblem, STALL_MS, uploadStalled, uploadText, summaryText, buildJobView, updateJobView } = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);

// Real English strings, so the assertions read like the UI text.
const en = createRequire(import.meta.url)('../locales/en.json').icloud;
const t = (k, v = {}) => String(en[k.replace(/^icloud\./, '')]).replace(/\{(\w+)\}/g, (_m, x) => v[x]);

const items = [
  { id: 'a', name: 'Alpha', status: 'uploaded' },
  { id: 'b', name: 'Bravo', status: 'uploading', uploadedPct: 40 },
  { id: 'c', name: 'DLP', status: 'failed', error: 'folder missing' },
  { id: 'd', name: 'Delta', status: 'skipped-unchanged' },
  { id: 'e', name: 'Echo', status: 'waiting-icloud' },
  { id: 'f', name: 'Foxtrot', status: 'packing' },
  { id: 'g', name: 'Golf', status: 'failed', error: 'ENOSPC' },
];

test('orderItems: problems first, then active, then done, stable inside a rank', () => {
  assert.deepEqual(orderItems(items).map((i) => i.id), ['c', 'g', 'e', 'b', 'f', 'a', 'd']);
});

test('orderItems: a slow upload is never an item problem; the stall is job-level', () => {
  const list = [{ id: 'x', name: 'X', status: 'uploaded' }, { id: 'y', name: 'Y', status: 'backed-up', stalledMs: STALL_MS }];
  assert.equal(isProblem(list[1]), false);
  assert.deepEqual(orderItems(list).map((i) => i.id), ['x', 'y']);
  assert.equal(uploadStalled({ upload: { total: 5, uploaded: 2, stalledMs: STALL_MS } }), true);
  assert.equal(uploadStalled({ upload: { total: 5, uploaded: 5, stalledMs: STALL_MS } }), false);
  assert.equal(uploadStalled({ upload: { total: 5, uploaded: 2, stalledMs: 1000 } }), false);
});

test('uploadText and summaryText show iCloud file counts after a backup', () => {
  const T = t;
  const job = { running: false, kind: 'backup', done: 3, failed: 0, phase: 'uploading', upload: { total: 58, uploaded: 12, stalledMs: 0, bytesUploaded: 50e6, bytesTotal: 200e6, etaMs: 180000 } };
  const up = 'Uploading to iCloud: 12 of 58 files (50 MB of 200 MB), about 3 min left. The other Mac cannot restore until the upload finishes.';
  assert.equal(uploadText(job, T), up);
  assert.equal(summaryText(job, T), `3 backed up, ${up}`);
  assert.equal(uploadText({ ...job, upload: { total: 58, uploaded: 58, stalledMs: 0 } }, T), '');
  assert.equal(uploadText({ ...job, upload: undefined }, T), '');
  assert.equal(itemPct({ status: 'backed-up' }), 100);
});

test('problemSummary names the problem projects and counts them', () => {
  const s = problemSummary({ items: items.slice(0, 5) }, t);
  assert.equal(s, '2 with problems: DLP (folder missing); Echo (waiting for download)');
});

test('problemSummary shortens long lists and is empty without problems', () => {
  const many = ['a', 'b', 'c', 'd'].map((n) => ({ id: n, name: n.toUpperCase(), status: 'failed', error: 'x' }));
  assert.equal(problemSummary({ items: many }, t), '4 with problems: A (x); B (x); C (x); …');
  assert.equal(problemSummary({ items: [{ id: 'a', name: 'A', status: 'uploaded' }] }, t), '');
});

test('itemAdvice gives a next step for problems only', () => {
  assert.equal(itemAdvice({ status: 'failed', error: 'folder missing' }, t), en.adviceMissing);
  assert.equal(itemAdvice({ status: 'failed', error: 'ENOSPC: no space' }, t), en.adviceSpace);
  assert.equal(itemAdvice({ status: 'backed-up', stalledMs: STALL_MS }, t), '');
  assert.equal(itemAdvice({ status: 'uploaded' }, t), '');
});

test('no 0% is shown while waiting for iCloud to upload', () => {
  for (const it of [{ status: 'uploading' }, { status: 'uploading', uploadedPct: 0 }]) {
    assert.equal(itemPct(it), null);
    assert.equal(itemStatusText(it, t), 'waiting for iCloud to upload');
    assert.doesNotMatch(itemStatusText(it, t), /0%/);
  }
  assert.equal(itemPct({ status: 'uploading', uploadedPct: 40 }), 40);
  assert.equal(itemStatusText({ status: 'uploading', uploadedPct: 40 }, t), 'uploading 40%');
});

// Scroll preservation needs a browser; the part that matters is testable with a tiny fake DOM:
// rows are reused by item id and the list is not rebuilt when the order is unchanged, so scrollTop survives.
function fakeEl(tag, attrs = {}, ...kids) {
  const el = {
    tag, attrs, hidden: !!attrs.hidden, className: attrs.class || '', style: {}, children: [], textContent: '', title: '',
    classList: { toggle() {} },
    append(...n) { el.children = n; },
    remove() { el.removed = true; },
  };
  el.children = kids;
  return el;
}
const h = (tag, attrs, ...kids) => fakeEl(tag, attrs, ...kids);
const job = (its) => ({ kind: 'backup', running: true, done: 0, total: its.length, bytesDone: 0, bytesTotal: 0, failed: 0, items: its });

test('updateJobView reuses row elements and leaves the list untouched when the order is unchanged', () => {
  const v = buildJobView(h);
  const its = [{ id: 'a', name: 'A', bytes: 1, status: 'uploading' }, { id: 'b', name: 'B', bytes: 1, status: 'uploaded' }];
  updateJobView(v, job(its), { h, t });
  const rowA = v.rows.get('a').el;
  const listRef = v.list.children;
  updateJobView(v, job(its.map((i) => ({ ...i }))), { h, t });
  assert.equal(v.rows.get('a').el, rowA);
  assert.equal(v.list.children, listRef, 'list children array is not replaced when nothing was reordered');
  updateJobView(v, job([{ id: 'a', name: 'A', bytes: 1, status: 'failed', error: 'x' }, { id: 'b', name: 'B', bytes: 1, status: 'uploaded' }]), { h, t });
  assert.equal(v.rows.get('a').el, rowA, 'the same element survives a status change');
});
