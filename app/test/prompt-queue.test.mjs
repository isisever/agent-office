// Prompts sent while a turn is busy: all are typed once, in order, none merged; queued bubbles survive a turn-end race.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { staleAfterTurn } from '../src/chat-pending.mjs';
const { createPromptTyper } = createRequire(import.meta.url)('../src/prompt-typer.js');

function harness() {
  const log = []; const timers = [];
  const typer = createPromptTyper({
    paste: (t) => log.push(`paste:${t}`), enter: () => log.push('enter'), delayMs: 300,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  return { log, timers, typer, fire: () => timers.shift().fn() };
}

test('three prompts sent inside the Enter gap are typed one at a time, each submitted alone, in order', () => {
  const h = harness();
  h.typer.type('one'); h.typer.type('two'); h.typer.type('three');
  assert.deepEqual(h.log, ['paste:one']);        // the others wait: they are not pasted into the same input box
  h.fire(); assert.deepEqual(h.log, ['paste:one', 'enter', 'paste:two']);
  h.fire(); h.fire();
  assert.deepEqual(h.log, ['paste:one', 'enter', 'paste:two', 'enter', 'paste:three', 'enter']);
  assert.equal(h.typer.pending(), 0);
});

test('a prompt sent after the previous one finished is typed at once', () => {
  const h = harness();
  h.typer.type('a'); h.fire();
  h.typer.type('b');
  assert.deepEqual(h.log, ['paste:a', 'enter', 'paste:b']);
});

test('a queued bubble is not swept while the next turn already runs (turn-end race)', () => {
  const meta = [{ text: 'two', at: 900 }, { text: 'three', at: 950 }];
  assert.deepEqual(staleAfterTurn(meta, 1000, 5000, 3000, true), []);          // turn 2 runs: both still queued/handled
  assert.deepEqual(staleAfterTurn(meta, 1000, 5000, 3000, false), [0, 1]);     // really idle: ghosts go
});
