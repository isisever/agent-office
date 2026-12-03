'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createTurnQueue } = require('../src/voice-say.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('B: a non-voice turn pushed ahead of a voice turn takes its own result, so the voice reply is not stolen', () => {
  const q = createTurnQueue();
  q.push('c', false); q.push('c', true);
  assert.equal(q.settleTurn('c', { type: 'result', result: 'resume ack' }), null);
  assert.equal(q.settleTurn('c', { type: 'result', result: 'Answer.' }).payload.say, 'Answer.');
});

test('B: the central send point (typePrompt GUI branch and the start prompt) pushes the mark; chatSend does not push again', () => {
  const m = read('main.js');
  const pushes = m.match(/voiceTurns\.push\(/g) || [];
  assert.equal(pushes.length, 2);
  const tp = m.slice(m.indexOf('function typePrompt('), m.indexOf('// a terminal tab: prompts are typed'));
  assert.match(tp, /voiceTurns\.push\(id, voice === true/);
  assert.match(m, /guiProc\?\.sendUser\(guiPrompt\)\) voiceTurns\.push\(id, false\)/);
  const cs = m.slice(m.indexOf('function chatSend('), m.indexOf('// --- v3.154 Studio chat'));
  assert.doesNotMatch(cs, /voiceTurns\.push/);
  assert.match(cs, /voice: voiceTurn, voiceSay/);
});

test('C: after a Stop, the aborted turn\'s late result does not settle the next voice turn', () => {
  const q = createTurnQueue();
  q.push('c', true);
  assert.equal(q.abortTurns('c', { late: true }).length, 1);
  q.push('c', true);
  assert.equal(q.settleTurn('c', { type: 'result', is_error: true, result: 'interrupted' }), null);   // late result of the stopped turn
  assert.equal(q.settleTurn('c', { type: 'result', result: 'Fresh.' }).payload.say, 'Fresh.');
});

test('C: a process exit abort leaves no stale guard behind', () => {
  const q = createTurnQueue();
  q.push('c', true); q.abortTurns('c', { late: true }); q.abortTurns('c');
  q.push('c', true);
  assert.equal(q.settleTurn('c', { type: 'result', result: 'Ok.' }).payload.say, 'Ok.');
});

test('C: Stop paths pass late:true', () => {
  const m = read('main.js');
  assert.equal((m.match(/abortTurns\(.*?\{ late: true \}\)/g) || []).length, 3);   // chat:interrupt, ctlStop and the voice think-timeout abort
});

test('A: hidden panes and a hidden chat end their voice conversation', () => {
  assert.match(read('renderer/app.js'), /p\.el\.hidden = id !== visible; if \(p\.el\.hidden\) endConversationFor\(id\)/);
  assert.match(read('renderer/chat.js'), /hide\(\) \{\s*endConversationFor\(ptyId\)/);
});

test('F: stray <say> tags are removed from the shown text and the speech, keeping the inner text', () => {
  const { extractSay, speechFor } = require('../src/voice-say.js');
  const r = extractSay('Hello <say>spoken part</say> world');
  assert.equal(r.rest, 'Hello spoken part world');
  assert.equal(extractSay('<say>Hi.</say>\n\nBody <say>x</say>').rest, 'Body x');
  assert.doesNotMatch(speechFor('Intro <say>stray</say> end.').text, /</);
});

test('a Stop while nothing is in flight sets no late-result guard: the next voice turn result is settled, not discarded', () => {
  const q = createTurnQueue();
  assert.deepEqual(q.abortTurns('c', { late: true }), []);
  q.push('c', true);
  assert.equal(q.settleTurn('c', { type: 'result', result: 'Real reply.' }).payload.say, 'Real reply.');
  q.push('c', true);
  assert.equal(q.abortTurns('c', { late: true }).length, 1);   // a turn was in flight: its late result is still dropped
  q.push('c', true);
  assert.equal(q.settleTurn('c', { type: 'result', result: 'late' }), null);
});
