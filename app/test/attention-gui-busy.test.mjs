import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const N = createRequire(import.meta.url)('../src/attention.js');

const proj = (name) => ({ id: `id-${name}`, name });

test('withBusy marks a project with a running GUI turn as busy, adding it when the office lacks it', () => {
  const out = N.withBusy([{ name: 'a', isBossBusy: false }, { name: 'b' }], new Set(['a', 'c']));
  assert.equal(out.find((p) => p.name === 'a').isBossBusy, true);
  assert.equal(out.find((p) => p.name === 'b').isBossBusy, undefined);
  assert.equal(out.find((p) => p.name === 'c').isBossBusy, true);
});

test('withBusy without busy names returns the office unchanged', () => {
  const office = [{ name: 'a' }];
  assert.equal(N.withBusy(office, new Set()), office);
});

test('a GUI-only turn that ends in a project nobody looks at becomes done, and clears once looked at', () => {
  const projects = [proj('a'), proj('b')];
  const busy = N.withBusy([], new Set(['a']));
  let r = N.nextAttention(N.emptyAttention(), projects, busy, 'id-b');
  assert.equal(r.attention.size, 0);
  r = N.nextAttention(r.state, projects, N.withBusy([], new Set()), 'id-b');
  assert.equal(r.attention.get('id-a'), 'done');
  r = N.nextAttention(r.state, projects, [], 'id-b');
  assert.equal(r.attention.get('id-a'), 'done');   // stays until the person looks
  r = N.nextAttention(r.state, projects, [], 'id-a');
  assert.equal(r.attention.size, 0);
});

const GS = createRequire(import.meta.url)('../src/gui-session.js');

test('turnFailed: an error result or a non-success subtype is a failed turn, a success is not', () => {
  assert.equal(GS.turnFailed({ type: 'result', subtype: 'success', is_error: false }), false);
  assert.equal(GS.turnFailed({ type: 'result', subtype: 'success', is_error: true }), true);
  assert.equal(GS.turnFailed({ type: 'result', subtype: 'error_max_turns' }), true);
  assert.equal(GS.turnFailed({ type: 'assistant' }), false);
});

test('an errored, stopped or exited GUI turn gets no done event and no done marker', () => {
  const projects = [proj('a'), proj('b')];
  let r = N.nextAttention(N.emptyAttention(), projects, N.withBusy([], new Set(['a'])), 'id-b');
  r = N.nextAttention(r.state, projects, N.withBusy([], new Set(), new Set(['a'])), 'id-b');
  assert.equal(r.attention.size, 0);
  assert.deepEqual(r.events, []);
});

test('a failed turn flag does not hide a later good turn: busy again, then quiet, is done', () => {
  const projects = [proj('a'), proj('b')];
  let r = N.nextAttention(N.emptyAttention(), projects, N.withBusy([], new Set(['a'])), 'id-b');
  r = N.nextAttention(r.state, projects, N.withBusy([], new Set(['a']), new Set(['a'])), 'id-b');   // busy wins over a stale flag
  r = N.nextAttention(r.state, projects, N.withBusy([], new Set()), 'id-b');
  assert.equal(r.attention.get('id-a'), 'done');
});

test('turnFailed survives alias merging', () => {
  const m = N.mergeAliases([{ name: 'a' }, { name: 'a-wt-1', turnFailed: true }], { 'a-wt-1': 'a' });
  assert.equal(m.get('a').turnFailed, true);
});

test('main feeds the GUI busy/failed names into nextAttention and skips staff workspaces and own-notice projects', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(src, /N\.withBusy\(N\.withWaits\(lastOffice, guiWaits\(\)\), gt\.busy, gt\.failed\)/);
  assert.match(src, /if \(!p \|\| p\.staffOwner\) continue;/);
  assert.match(src, /ev\.kind === 'done' && ownDoneNotice\(p\.id\)/);
});
