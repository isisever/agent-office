// Studio chat: a sent message's local bubble is reconciled with the transcript's copy by text, never by position.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, sameMessage, findPending, staleAfterTurn } from '../src/chat-pending.mjs';

const now = 1_000_000;

test('normalizeText ignores case, spacing, wrappers, quotes and image notes', () => {
  assert.equal(normalizeText('  Hello   World \n'), 'hello world');
  assert.equal(normalizeText('hi <system-reminder>queued while busy</system-reminder>'), 'hi');
  assert.equal(normalizeText('> quoted\n\nmy reply\n\n2 images'), 'my reply');
});

test('sameMessage tolerates wrappers around the text but not different messages', () => {
  assert.equal(sameMessage('uxci raporu', 'Queued: uxci raporu'), true);
  assert.equal(sameMessage('first message', 'second message'), false);
  assert.equal(sameMessage('', ''), true);
});

test('a queued text-only message matches its own echo, not the older image echo ahead of it', () => {
  const pending = [
    { text: 'look at this screenshot', at: now - 5000 },   // the previous message (had an image), still unechoed
    { text: 'is the report work started?', at: now - 1000 },
  ];
  assert.equal(findPending(pending, 'is the report work started?', now), 1);
  assert.equal(findPending(pending, 'look at this screenshot', now), 0);
});

test('an unrelated transcript message consumes nothing', () => {
  assert.equal(findPending([{ text: 'a question', at: now }], 'something else entirely', now), -1);
});

test('identical repeated messages are consumed oldest first; expired entries are skipped', () => {
  const pending = [{ text: 'ok', at: now - 500000 }, { text: 'ok please', at: now - 2000 }, { text: 'ok please', at: now - 1000 }];
  assert.equal(findPending(pending, 'ok please', now), 1);
  pending.splice(1, 1);
  assert.equal(findPending(pending, 'ok please', now), 1);
});

test('an exact match beats an earlier partial one', () => {
  const pending = [{ text: 'fix the bug in login', at: now - 3000 }, { text: 'fix the bug', at: now - 2000 }];
  assert.equal(findPending(pending, 'fix the bug', now), 1);
  assert.equal(findPending(pending, 'fix the bug in login', now), 0);
});

test('a long text truncated by the transcript (trailing ellipsis) still matches', () => {
  const long = 'word '.repeat(6000).trim();
  const cut = `${long.slice(0, 20000)}…`;
  assert.equal(findPending([{ text: long, at: now }], cut, now), 0);
  assert.equal(sameMessage(`${long}…`, long), true);
});

test('a queued message still matches its echo after a long tool run (no 2 minute cut-off)', () => {
  const pending = [{ text: 'stop and check the logs', at: now - 10 * 60 * 1000 }];
  assert.equal(findPending(pending, 'stop and check the logs', now), 0);
});

test('staleAfterTurn drops only entries sent before the turn ended, after the grace period', () => {
  const meta = [{ text: 'old', at: now - 5000 }, { text: 'new', at: now + 1000 }];
  assert.deepEqual(staleAfterTurn(meta, now, now + 1000), []);
  assert.deepEqual(staleAfterTurn(meta, now, now + 3500), [0]);
  assert.deepEqual(staleAfterTurn(meta, 0, now + 9999), []);
});
