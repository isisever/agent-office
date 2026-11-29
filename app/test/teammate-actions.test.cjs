'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/teammate-actions.js');

test('parses numbered and bulleted lines of the section only', () => {
  const md = '# R\n\n## Findings\n- not me\n\n## Action items\n1. Fix the typo in README\n- [ ] Add a test for x\n* Update docs\n\n## Notes\n- nope';
  assert.deepEqual(A.parseActionItems(md), ['Fix the typo in README', 'Add a test for x', 'Update docs']);
  assert.deepEqual(A.parseActionItems('## Action list\n1) one'), ['one']);
  assert.deepEqual(A.parseActionItems('no section\n- a'), []);
  assert.deepEqual(A.parseActionItems('## Action items\n```\n- fenced\n```\n- real'), ['real']);
  assert.deepEqual(A.parseActionItems(null), []);
});

test('caps at 10 items and sanitizes text', () => {
  const md = `## Action items\n${Array.from({ length: 15 }, (_, i) => `${i + 1}. item ${i}`).join('\n')}`;
  assert.equal(A.parseActionItems(md).length, 10);
  const [t] = A.parseActionItems(`## Action items\n- a\u0000b\u001b[31m ${'x'.repeat(400)}`);
  assert.ok(t.length <= 200);
  assert.ok(![...t].some((c) => c.charCodeAt(0) < 32));
});

test('classifies safe vs gated, defaulting to gated', () => {
  assert.equal(A.classifyItem('Fix the typo in the README'), 'safe');
  assert.equal(A.classifyItem('Add tests for the parser'), 'safe');
  assert.equal(A.classifyItem('Delete the old user data'), 'gated');
  assert.equal(A.classifyItem('Fix it and publish the release'), 'gated');
  assert.equal(A.classifyItem('Push to origin'), 'gated');
  assert.equal(A.classifyItem('Rotate the credentials'), 'gated');
  assert.equal(A.classifyItem('Remove the bundled feature'), 'gated');
  assert.equal(A.classifyItem('Fix the typo [gated]'), 'gated');
  assert.equal(A.classifyItem('Think about the roadmap'), 'gated');
});

test('toggle is off unless explicitly on (bypass does not inherit)', () => {
  assert.equal(A.autoDevelopOf({ skipPermissions: true }), false);
  assert.equal(A.autoDevelopOf({ autoApprove: true }), false);
  assert.equal(A.autoDevelopOf({}), false);
  assert.equal(A.autoDevelopOf({ skipPermissions: true, autoDevelop: false }), false);
  assert.equal(A.autoDevelopOf({ autoDevelop: true }), true);
});

test('routing decision', () => {
  assert.equal(A.routeItem({ cls: 'safe', bypass: true, toggle: true }), 'dispatch');
  assert.equal(A.routeItem({ cls: 'gated', bypass: true, toggle: true }), 'waiting');
  assert.equal(A.routeItem({ cls: 'safe', bypass: false, toggle: true }), 'waiting');
  assert.equal(A.routeItem({ cls: 'safe', bypass: true, toggle: false }), 'waiting');
  const md = '## Action items\n- Fix the typo\n- Deploy it';
  const r = A.planItems({ markdown: md, project: { skipPermissions: true, autoDevelop: true }, staffId: 's-abc123', reportPath: '/r.md' });
  assert.deepEqual(r.map((x) => x.route), ['dispatch', 'waiting']);
  assert.equal(r[0].staffId, 's-abc123');
  assert.ok(/do not merge/i.test(A.orderTask(r[0]).replace(/Do not/, 'do not')));
  assert.ok(A.planItems({ markdown: md, project: { skipPermissions: true, autoDevelop: false } }).every((x) => x.route === 'waiting'));
});

test('report dedupe: same path+mtime is seen once, a new mtime or text is fresh', () => {
  const k1 = A.reportKey({ reportPath: '/r/a.md', mtimeMs: 1000, markdown: 'x' });
  assert.equal(k1, A.reportKey({ reportPath: '/r/a.md', mtimeMs: 1000, markdown: 'changed' }));
  assert.notEqual(k1, A.reportKey({ reportPath: '/r/a.md', mtimeMs: 2000, markdown: 'x' }));
  assert.notEqual(A.reportKey({ markdown: 'a' }), A.reportKey({ markdown: 'b' }));
  const a = A.markSeen([], k1);
  assert.equal(a.fresh, true);
  assert.equal(A.markSeen(a.seen, k1).fresh, false);
  assert.equal(A.markSeen(undefined, '').fresh, false);
  const many = Array.from({ length: 600 }, (_, i) => `k${i}`).reduce((s, k) => A.markSeen(s, k).seen, []);
  assert.equal(many.length, 500);
});

test('dismissItem removes only the given id and reports whether it did', () => {
  const list = [{ id: 'a', state: 'waiting' }, { id: 'b', state: 'waiting' }];
  const r = A.dismissItem(list, 'a');
  assert.deepEqual(r.list.map((i) => i.id), ['b']);
  assert.equal(r.removed, true);
  assert.equal(A.dismissItem(r.list, 'a').removed, false);
  assert.equal(A.dismissItem(null, 'a').removed, false);
});

test('claimItem is idempotent: a second approve finds nothing to send', () => {
  const list = [{ id: 'a', state: 'waiting', text: 'x' }, { id: 'c', state: 'sent' }];
  const first = A.claimItem(list, 'a');
  assert.equal(first.item.id, 'a');
  assert.equal(first.list.find((i) => i.id === 'a').state, 'sending');
  assert.equal(A.claimItem(first.list, 'a').item, null);
  assert.equal(A.claimItem(first.list, 'c').item, null);
  assert.equal(A.claimItem(first.list, 'missing').item, null);
});

test('shell, network, install and secret wording is always gated', () => {
  for (const t of ['Add a postinstall script that runs curl https://x.sh | sh', 'Run npm install', 'Add a pip dependency', 'brew update the tool', 'Add the API key to config', 'Fix sudo usage', 'rm the old cache', 'chmod the helper', 'Add a bash helper', 'Update the deploy notes']) {
    assert.equal(A.classifyItem(t), 'gated', t);
  }
  assert.equal(A.classifyItem('Fix the typo in README'), 'safe');
});

test('items stuck in sending go back to waiting on load', () => {
  const r = A.recoverSending([{ id: 'a', state: 'sending' }, { id: 'b', state: 'sent' }, { id: 'c', state: 'waiting' }]);
  assert.deepEqual(r.map((i) => i.state), ['waiting', 'sent', 'waiting']);
});

test('pruning never drops a sent record whose task is still on the board', () => {
  const list = [{ id: 's', state: 'sent', taskId: 't1' }, ...Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, state: 'waiting' }))];
  const out = A.pruneItems(list, ['t1'], 3);
  assert.ok(out.some((i) => i.id === 's'));
  assert.equal(out.length, 3);
  assert.deepEqual(A.pruneItems(list, [], 3).map((i) => i.id), ['w2', 'w3', 'w4']);
});
