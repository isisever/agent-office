'use strict';
const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../src/mail-card-model.mjs');

test('draftsForTab matches by tab or staff id and hides finished drafts', async () => {
  const { draftsForTab } = await load();
  const now = 1_000_000_000;
  const drafts = [
    { id: 'a', status: 'pending', tab: '7' },
    { id: 'b', status: 'pending', staffId: 's:7' },
    { id: 'c', status: 'pending', staffId: 's:8' },
    { id: 'd', status: 'discarded', tab: '7' },
    { id: 'e', status: 'sent', tab: '7', sentAt: now - 1000 },
    { id: 'f', status: 'sent', tab: '7', sentAt: now - 3_600_000 },
    { id: 'g', status: 'failed', tab: '7' },
  ];
  assert.deepStrictEqual(draftsForTab(drafts, 7, now).map((d) => d.id), ['a', 'b', 'e', 'g']);
  assert.deepStrictEqual(draftsForTab(drafts, '', now), []);
  assert.deepStrictEqual(draftsForTab(null, '7', now), []);
});

test('bodyPreview keeps three lines and flags the rest', async () => {
  const { bodyPreview } = await load();
  assert.deepStrictEqual(bodyPreview('a\r\nb\nc\nd\n\n'), { lines: ['a', 'b', 'c'], more: true });
  assert.deepStrictEqual(bodyPreview('a\nb'), { lines: ['a', 'b'], more: false });
  assert.deepStrictEqual(bodyPreview(undefined), { lines: [], more: false });
});

test('formatSize', async () => {
  const { formatSize } = await load();
  assert.strictEqual(formatSize(512), '512 B');
  assert.strictEqual(formatSize(2048), '2.0 KB');
  assert.strictEqual(formatSize(5 * 1024 * 1024), '5.0 MB');
});
