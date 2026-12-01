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

test('a dead tab drops the queued prompts, reports them and still releases held keys', () => {
  const log = []; const timers = []; let alive = true; let dropped = [];
  const typer = createPromptTyper({
    paste: (t) => log.push(`paste:${t}`), enter: () => log.push('enter'), alive: () => alive,
    onIdle: () => log.push('idle'), onDrop: (t) => { dropped = t; }, setTimer: (fn) => timers.push(fn),
  });
  typer.type('one'); typer.type('two');
  alive = false; timers.shift()();
  assert.deepEqual(log, ['paste:one', 'idle']);
  assert.deepEqual(dropped, ['two']);
});

test('held keys are released only once the typer queue is empty', () => {
  const log = []; const timers = [];
  const typer = createPromptTyper({ paste: (t) => log.push(`paste:${t}`), enter: () => log.push('enter'), onIdle: () => log.push('idle'), setTimer: (fn) => timers.push(fn) });
  typer.type('a'); typer.type('b');
  timers.shift()(); assert.ok(!log.includes('idle'));
  timers.shift()(); assert.deepEqual(log.slice(-2), ['enter', 'idle']);
});

test('queued_command attachment lines become user items in order, once, string or content-array prompts', () => {
  const { chatItems } = createRequire(import.meta.url)('../src/chat.js');
  const L = (o) => JSON.stringify(o);
  const text = [
    L({ type: 'user', uuid: 'u1', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'first' } }),
    L({ type: 'attachment', uuid: 'a1', timestamp: '2026-01-01T00:00:01Z', attachment: { type: 'queued_command', prompt: 'second prompt', reason: 'absorbed_mid_turn' } }),
    L({ type: 'attachment', uuid: 'a2', timestamp: '2026-01-01T00:00:02Z', attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'third prompt' }] } }),
    L({ type: 'user', uuid: 'u2', timestamp: '2026-01-01T00:00:03Z', message: { role: 'user', content: 'second prompt' } }),
  ].join('\n');
  const users = chatItems(text).filter((i) => i.kind === 'user').map((i) => i.text);
  assert.deepEqual(users, ['first', 'second prompt', 'third prompt']);
});
