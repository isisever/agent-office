// Contract v3.150: the flat Projects list's pure logic (account tag rule, row view, Esc in the filter, account search).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { showAccountTags, projectRowView, escClearsFilter, projectHeadState, sessionRowState, newlyNeedingYou, recentPage, RECENT_PAGE } from '../src/studio-projects.mjs';
import { studioGroups } from '../src/studio-view.mjs';

test('account tags show only when more than one account is in use', () => {
  assert.equal(showAccountTags([{ account: 'A' }, { account: 'A' }, { account: '' }]), false);
  assert.equal(showAccountTags([{ account: 'A' }, { account: 'B' }]), true);
  assert.equal(showAccountTags([]), false);
  assert.equal(showAccountTags(null), false);
});

test('sessions are listed only for an expanded project', () => {
  const g = { id: 'a', running: [{ n: 1, isRunning: true }], recent: [{ sessionId: 'x' }] };
  const open = projectRowView(g);
  assert.deepEqual([open.expanded, open.expandable, open.count, open.live, open.busy], [true, true, 2, true, false]);
  assert.equal(projectRowView(g, { closed: new Set(['a']) }).expanded, false);
  assert.equal(projectRowView(g, { closed: new Set(['a']), query: 'x' }).expanded, true);   // filtering opens matches
  const none = projectRowView({ id: 'b', running: [], recent: [] });
  assert.deepEqual([none.expanded, none.expandable, none.count], [false, false, 0]);
  // only closed tabs / ended workers: the project must still expand to reach its "Closed sessions" group
  const onlyClosed = projectRowView({ id: 'd', running: [], recent: [] }, { closedCount: 13 });
  assert.deepEqual([onlyClosed.expanded, onlyClosed.expandable, onlyClosed.count], [true, true, 0]);
  assert.equal(projectRowView({ id: 'd', running: [], recent: [] }, { closedCount: 13, closed: new Set(['d']) }).expanded, false);
  assert.equal(projectRowView({ id: 'c', running: [{ n: 1, busy: true }] }).busy, true);
  assert.equal(projectRowView({ id: 'c', running: [{ n: 1, waiting: true }] }).busy, false);   // waiting is not "working"
});

test('Esc clears a filled filter box only', () => {
  assert.equal(escClearsFilter('Escape', 'abc'), true);
  assert.equal(escClearsFilter('Escape', ''), false);
  assert.equal(escClearsFilter('a', 'abc'), false);
});

test('the filter matches the owning account too, keeping all that project\'s sessions', () => {
  const projects = [
    { id: 'p1', name: 'Alpha', account: 'Work', running: [{ n: 1, title: 'one' }], recent: [] },
    { id: 'p2', name: 'Beta', account: 'Home', running: [{ n: 1, title: 'two' }], recent: [] },
  ];
  const out = studioGroups(projects, { query: 'work', ordered: true });
  assert.deepEqual(out.map((g) => g.id), ['p1']);
  assert.equal(out[0].running.length, 1);
});

test('needsYou: a permission prompt or any waiting session; counts waiting sessions', () => {
  const w = projectRowView({ id: 'w', running: [{ n: 1, waiting: true }, { n: 2, waiting: true }, { n: 3, busy: true }] });
  assert.deepEqual([w.needsYou, w.waitingCount, w.busy], [true, 2, true]);
  const p = projectRowView({ id: 'p', running: [], recent: [], attention: 'permission' });
  assert.deepEqual([p.needsYou, p.waitingCount], [true, 1]);
  assert.equal(projectRowView({ id: 'i', running: [{ n: 1, isRunning: true }] }).needsYou, false);
});

test('head state: priority needs > working > done > nothing; collapsed waiting child frames the head (B)', () => {
  const g = { id: 'a', running: [{ n: 1, waiting: true }], recent: [], attention: 'done' };
  assert.equal(projectHeadState(projectRowView(g, { closed: new Set(['a']) }), g), 'needs');
  assert.equal(projectHeadState(projectRowView(g), g), 'needs-child');
  const hidden = { id: 'a', running: [], recent: [{ sessionId: 's' }], attention: 'permission' };
  assert.equal(projectHeadState(projectRowView(hidden), hidden), 'needs');   // no waiting session listed
  const b = { id: 'b', running: [{ n: 1, busy: true }], attention: 'done' };
  assert.equal(projectHeadState(projectRowView(b), b), 'working');
  const d = { id: 'd', running: [{ n: 1, isRunning: true }], attention: 'done' };
  assert.equal(projectHeadState(projectRowView(d), d), 'done');   // D: check + bold name, no frame
  const idle = { id: 'i', running: [{ n: 1, isRunning: true }], attention: null };
  assert.equal(projectHeadState(projectRowView(idle), idle), '');   // C: live but idle shows nothing
});

test('session row state priority: needs > working > asleep > nothing', () => {
  assert.equal(sessionRowState({ waiting: true, busy: true, isAsleep: true }), 'needs');
  assert.equal(sessionRowState({ busy: true, isAsleep: true }), 'working');
  assert.equal(sessionRowState({ isAsleep: true }), 'asleep');
  assert.equal(sessionRowState({ isRunning: true }), '');
});

test('newlyNeedingYou announces only false -> true changes', () => {
  assert.deepEqual(newlyNeedingYou(new Set(['a']), new Set(['a', 'b'])), ['b']);
  assert.deepEqual(newlyNeedingYou(new Set(['a']), new Set(['a'])), []);
});

test('a project with open sessions and closed ones is expandable and keeps its Closed group reachable', () => {
  const g = { id: 'p', name: 'P', sessions: [], running: [{ n: 1, ptyId: 'p' }, { n: 2, ptyId: 'p:2' }], recent: [] };
  const v = projectRowView(g, { closedCount: 1 });
  assert.equal(v.expandable, true);
  assert.equal(v.expanded, true);
  const none = projectRowView({ ...g, running: [] }, { closedCount: 2 });
  assert.equal(none.expandable, true);
});

test('recent sessions are paged: a page at first, "Show more" reveals the rest, a filter lists every match', () => {
  const list = Array.from({ length: 23 }, (_, i) => ({ sessionId: `s${i}` }));
  const first = recentPage(list);
  assert.deepEqual([first.rows.length, first.rest, first.canLess], [RECENT_PAGE, 13, false]);
  assert.equal(first.rows[0].sessionId, 's0');   // newest first is kept
  const second = recentPage(list, 2 * RECENT_PAGE);
  assert.deepEqual([second.rows.length, second.rest, second.canLess], [20, 3, true]);
  const all = recentPage(list, 3 * RECENT_PAGE);
  assert.deepEqual([all.rows.length, all.rest, all.canLess], [23, 0, true]);
  assert.deepEqual([recentPage(list, 0).rows.length, recentPage(list, NaN).rows.length], [RECENT_PAGE, RECENT_PAGE]);   // never less than a page
  const searched = recentPage(list, RECENT_PAGE, 'foo');
  assert.deepEqual([searched.rows.length, searched.rest, searched.canLess], [23, 0, false]);
  const few = recentPage(list.slice(0, 4), 2 * RECENT_PAGE);
  assert.deepEqual([few.rows.length, few.rest, few.canLess], [4, 0, false]);
  assert.deepEqual(recentPage(null), { rows: [], rest: 0, canLess: false });
});
