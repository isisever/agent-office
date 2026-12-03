// Regression: an unprompted turn (a background agent's task notification) ends with its own `result` that no voice
// message caused; it must not eat the voice turn. A terminal tab's voice turn settles when the tab goes idle.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createTurnQueue, replyPayload, errorReplyPayload } = require('../src/voice-say.js');
const { createTermVoice } = require('../src/term-voice.js');

const NOTE = { type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>a1</task-id>\n</task-notification>' } };
const NOTE_SYS = { type: 'system', subtype: 'task_notification' };

test('a notification turn first, then the slow real reply: the real reply is spoken', () => {
  const q = createTurnQueue();
  q.noteMessage('c1', NOTE);          // an unprompted turn begins (nothing of ours is running)
  q.push('c1', true);                 // the person speaks meanwhile
  assert.strictEqual(q.settleTurn('c1', { type: 'result', result: 'Background agent finished.' }), null);
  assert.strictEqual(q.pending('c1'), 1);
  const t = q.settleTurn('c1', { type: 'result', result: '<say>Done.</say> Details.' });
  assert.strictEqual(t.payload.say, 'Done.');
  assert.strictEqual(q.pending('c1'), 0);
});

test('two notification turns in a row settle nothing; the stream system message counts too', () => {
  const q = createTurnQueue();
  q.noteMessage('c1', NOTE_SYS);
  assert.strictEqual(q.settleTurn('c1', { result: 'first' }), null);
  q.push('c1', true);
  q.noteMessage('c1', NOTE);          // a turn of ours runs: a notice is not a new unprompted turn
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Mine.</say>' }).payload.say, 'Mine.');
  q.noteMessage('c1', NOTE);
  assert.strictEqual(q.settleTurn('c1', { result: 'second' }), null);
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Again.</say>' }).payload.say, 'Again.');
});

test('a notice while the voice turn runs does not swallow the voice reply', () => {
  const q = createTurnQueue();
  q.push('c1', true);
  q.noteMessage('c1', NOTE);
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Hi.</say>' }).payload.say, 'Hi.');
});

test('a non-voice turn and an error result still settle at once', () => {
  const q = createTurnQueue();
  q.push('c1', false);
  assert.strictEqual(q.settleTurn('c1', { result: 'x' }), null);
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { is_error: true, result: 'boom' }).payload.error, true);
});

test('think-timeout abort: abortTurns drops the pending voice turn with an error settle, and the main side exposes it', () => {
  const q = createTurnQueue();
  const sink = () => {};
  q.push('c1', true, sink);
  const out = q.abortTurns('c1', { late: true });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].sink, sink);
  assert.strictEqual(out[0].payload.error, true);
  assert.strictEqual(q.pending('c1'), 0);
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  const rend = fs.readFileSync(path.join(root, 'renderer', 'voice-conversation.js'), 'utf8');
  assert.match(main, /ipcMain\.handle\('chat:abortVoice'/);
  assert.match(preload, /abortVoice: \(id\) => ipcRenderer\.invoke\('chat:abortVoice'/);
  assert.match(rend, /chat\.abortVoice\(chatId\)/);
  assert.match(rend, /autoListen: Boolean\(conv\.convAutoListen\)/);
});

function harness(over = {}) {
  let t = 1000;
  const st = { state: 'busy', answer: '<say>All done.</say> More text.' };
  const sent = [];
  const tv = createTermVoice({
    stateOf: () => st.state, lastAnswer: () => st.answer, speak: (x) => replyPayload('tab', x),
    deliver: (id, sink, payload) => sent.push({ id, sink, payload: payload || errorReplyPayload(id) }), now: () => t, ...over,
  });
  return { tv, st, sent, advance: (ms) => { t += ms; } };
}

test('terminal tab: the voice turn settles on idle and the phone sink gets the spoken payload', () => {
  const { tv, st, sent, advance } = harness();
  const sink = () => {};
  tv.start('tab', sink);
  tv.tick(); assert.strictEqual(sent.length, 0);          // busy: keep waiting
  advance(5000); st.state = 'idle'; tv.tick();
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].sink, sink);
  assert.strictEqual(sent[0].payload.say, 'All done.');
  assert.strictEqual(tv.size(), 0);
});

test('terminal tab: a say-less answer is spoken through the fallback summary', () => {
  const { tv, st, sent } = harness();
  st.answer = 'The files are fixed. Tests pass. Extra detail follows here.';
  tv.start('tab', () => {}); tv.tick(); st.state = 'idle'; tv.tick();
  assert.strictEqual(sent[0].payload.say, 'The files are fixed. Tests pass.');
});

test('terminal tab: a later voice message replaces the pending one (earlier sink released, one reply)', () => {
  const { tv, st, sent } = harness();
  const a = () => {}; const b = () => {};
  tv.start('tab', a); tv.tick();
  tv.start('tab', b);
  assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0].sink, a); assert.strictEqual(sent[0].payload.error, true);
  tv.tick(); st.state = 'idle'; tv.tick();
  assert.strictEqual(sent.length, 2); assert.strictEqual(sent[1].sink, b); assert.strictEqual(sent[1].payload.say, 'All done.');
});

test('terminal tab: no idle within the limit refuses the turn so the phone listens again', () => {
  const { tv, sent, advance } = harness();
  const sink = () => {};
  tv.start('tab', sink);
  advance(60000); tv.tick(); assert.strictEqual(sent.length, 0);
  advance(61000); tv.tick();
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].sink, sink);
  assert.strictEqual(sent[0].payload.error, true);
  assert.strictEqual(tv.size(), 0);
});

test('terminal tab: a tab that never ran, or is gone, or is stopped, refuses instead of speaking a stale answer', () => {
  const h = harness(); h.st.state = 'idle';
  h.tv.start('tab', () => {}); h.tv.tick(); assert.strictEqual(h.sent.length, 0);
  h.advance(7000); h.tv.tick(); assert.strictEqual(h.sent[0].payload.error, true);
  const g = harness(); g.st.state = 'gone'; g.tv.start('tab', () => {}); g.tv.tick(); assert.strictEqual(g.sent[0].payload.error, true);
  const s = harness(); s.tv.start('tab', () => {}); s.tv.abort('tab'); assert.strictEqual(s.sent[0].payload.error, true);
});
