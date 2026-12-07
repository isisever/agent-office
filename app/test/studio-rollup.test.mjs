// The collapsed-group roll-up: priority, counts, clearing with the rows, and revealing a hidden project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupRollup, rollupStateOf, groupToReveal } from '../src/studio-rollup.mjs';

const P = (id, o = {}) => ({ id, name: id, running: [], recent: [], attention: null, ...o });

test('waiting beats done beats working, and the count is of the winning state only', () => {
  const items = [P('a', { running: [{ busy: true }] }), P('b', { attention: 'done' }), P('c', { running: [{ waiting: true }] }), P('d', { attention: 'permission' })];
  const r = groupRollup(items);
  assert.equal(r.state, 'waiting');
  assert.equal(r.count, 2);
  assert.deepEqual(r.counts, { waiting: 2, done: 1, working: 1 });
  assert.deepEqual(r.projects.map((p) => p.state), ['waiting', 'waiting', 'done', 'working']);
});

test('done shows when nothing waits; working when only that', () => {
  assert.equal(groupRollup([P('a', { running: [{ busy: true }] }), P('b', { attention: 'done' })]).state, 'done');
  const w = groupRollup([P('a', { running: [{ busy: true }] }), P('b')]);
  assert.equal(w.state, 'working');
  assert.equal(w.count, 1);
});

test('clears exactly when the rows clear', () => {
  const p = P('a', { attention: 'done' });
  assert.equal(groupRollup([p]).state, 'done');
  p.attention = null;
  assert.deepEqual(groupRollup([p]), { state: '', count: 0, counts: { waiting: 0, done: 0, working: 0 }, projects: [] });
  assert.equal(groupRollup([]).state, '');
  assert.equal(groupRollup(null).state, '');
});

test('remote rows follow remoteState', () => {
  assert.equal(rollupStateOf({ remote: true, online: true, state: 'running', status: 'approval' }), 'waiting');
  assert.equal(rollupStateOf({ remote: true, online: true, state: 'running', status: 'working' }), 'working');
  assert.equal(rollupStateOf({ remote: true, online: false, state: 'running', status: 'waiting' }), '');
  assert.equal(groupRollup([{ remote: true, key: 'k', name: 'r', online: true, state: 'running', status: 'waiting' }]).projects[0].id, 'k');
});

test('groupToReveal finds the collapsed group hiding a project', () => {
  const sections = [{ name: '', items: [P('x')] }, { name: 'G', items: [P('a'), P('b')] }, { name: 'H', items: [P('c')] }];
  assert.equal(groupToReveal(sections, 'b', new Set(['G'])), 'G');
  assert.equal(groupToReveal(sections, 'b', new Set(['H'])), '');
  assert.equal(groupToReveal(sections, 'x', new Set(['G', 'H'])), '');
  assert.equal(groupToReveal(sections, 'zz', new Set(['G'])), '');
});

test('groupToReveal also opens the group of a project that is already current', () => {
  const sections = [{ name: 'G', items: [{ id: 'cur', current: true }] }];
  assert.equal(groupToReveal(sections, 'cur', new Set(['G'])), 'G');
});

test('main sends studio:reveal-project from the notification click and preload exposes it', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const pre = readFileSync(new URL('../preload.js', import.meta.url), 'utf8');
  assert.match(main, /send\('studio:reveal-project', projectId\)/);
  assert.match(pre, /onReveal: listen\('studio:reveal-project'\)/);
});

test('a collapsed group with one finished project among working ones shows done (not working)', () => {
  const items = [P('a', { running: [{ busy: true }] }), P('b', { attention: 'done' }), P('c', {})];
  const r = groupRollup(items);
  assert.equal(r.state, 'done');
  assert.equal(r.count, 1);
  assert.deepEqual(r.projects.map((p) => p.id), ['b', 'a']);
});
