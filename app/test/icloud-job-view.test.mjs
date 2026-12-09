import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

// The renderer file is an ES module inside a CommonJS package, so it is loaded from a data URL.
const src = fs.readFileSync(new URL('../renderer/icloud-job-view.js', import.meta.url), 'utf8');
const { orderItems, problemSummary, itemPct, itemStatusText, itemAdvice, isProblem, STALL_MS, buildJobView, updateJobView } = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);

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

test('orderItems: an upload stalled for 5 minutes counts as a problem and moves up', () => {
  const list = [{ id: 'x', name: 'X', status: 'uploaded' }, { id: 'y', name: 'Y', status: 'uploading', uploadedPct: 10, stalledMs: STALL_MS }];
  assert.equal(isProblem(list[1]), true);
  assert.deepEqual(orderItems(list).map((i) => i.id), ['y', 'x']);
});

test('problemSummary names the problem projects and counts them', () => {
  const s = problemSummary({ items: items.slice(0, 5) }, t);
  assert.equal(s, '2 with problems: DLP (folder missing); Echo (waiting for iCloud)');
});

test('problemSummary shortens long lists and is empty without problems', () => {
  const many = ['a', 'b', 'c', 'd'].map((n) => ({ id: n, name: n.toUpperCase(), status: 'failed', error: 'x' }));
  assert.equal(problemSummary({ items: many }, t), '4 with problems: A (x); B (x); C (x); …');
  assert.equal(problemSummary({ items: [{ id: 'a', name: 'A', status: 'uploaded' }] }, t), '');
});

test('itemAdvice gives a next step for problems only', () => {
  assert.equal(itemAdvice({ status: 'failed', error: 'folder missing' }, t), en.adviceMissing);
  assert.equal(itemAdvice({ status: 'failed', error: 'ENOSPC: no space' }, t), en.adviceSpace);
  assert.equal(itemAdvice({ status: 'uploading', uploadedPct: 5, stalledMs: STALL_MS }, t), en.adviceStalled);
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
