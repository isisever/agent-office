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
