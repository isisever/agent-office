import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/voice-state.mjs';

const run = (events, m = S.initial()) => events.reduce((acc, ev) => { const r = S.step(acc.model, ev); return { model: r.model, effects: [...acc.effects, ...r.effects] }; }, { model: m, effects: [] });
const types = (r) => r.effects.map((e) => e.type);

test('full loop: toggle, transcript, reply, spoken, listening again', () => {
  const r = run([{ type: 'toggle' }, { type: 'transcript', text: 'bugün ne var', now: 1000 }, { type: 'reply', text: 'Hiçbir şey yok.' }, { type: 'spoken', now: 5000 }]);
  assert.deepEqual(types(r), ['listen', 'stop-listen', 'send', 'speak', 'listen']);
  assert.equal(r.model.state, 'listening');
  assert.equal(r.model.gateUntil, 5000 + S.GATE_MS);
  assert.equal(r.effects.find((e) => e.type === 'send').text, 'bugün ne var');
});
test('half-duplex: the mic is closed while speaking and for the gate after it', () => {
  let m = run([{ type: 'toggle' }, { type: 'transcript', text: 'x y', now: 0 }, { type: 'reply', text: 'Cevap burada.' }]).model;
  assert.equal(S.micOpen(m, 1e9), false);
  m = S.step(m, { type: 'spoken', now: 1000 }).model;
  assert.equal(S.micOpen(m, 1200), false);
  assert.equal(S.micOpen(m, 1400), true);
  const early = S.step(m, { type: 'transcript', text: 'tamam peki', now: 1200 });
  assert.equal(early.effects[0].why, 'gate');
  assert.equal(early.model.state, 'listening');
});
test('echo-drop: a transcript of the last spoken text is dropped, a real answer goes through', () => {
  const m = run([{ type: 'toggle' }, { type: 'transcript', text: 'merhaba', now: 0 }, { type: 'reply', text: 'Başlayayım mı? Anladım.' }, { type: 'spoken', now: 100 }]).model;
  const echo = S.step(m, { type: 'transcript', text: 'Başlayayım mı', now: 9000 });
  assert.equal(echo.effects[0].why, 'echo');
  assert.equal(echo.model.state, 'listening');
  const real = S.step(m, { type: 'transcript', text: 'evet başla', now: 9000 });
  assert.equal(real.model.state, 'thinking');
});
test('barge-in: tapping the orb while speaking stops speech and listens at once', () => {
  const m = run([{ type: 'toggle' }, { type: 'transcript', text: 'a b', now: 0 }, { type: 'reply', text: 'Uzun cevap.' }]).model;
  const r = S.step(m, { type: 'tap-orb' });
  assert.deepEqual(r.effects.map((e) => e.type), ['stop-speech', 'listen']);
  assert.equal(S.micOpen(r.model, 0), true);
});
test('toggle off, errors and empty replies', () => {
  const on = S.step(S.initial(), { type: 'toggle' }).model;
  const off = S.step(on, { type: 'toggle' });
  assert.equal(off.model.state, 'off');
  assert.deepEqual(off.effects.map((e) => e.type), ['stop-listen', 'stop-speech']);
  const err = S.step(on, { type: 'error', reason: 'mic' });
  assert.deepEqual([err.model.state, err.model.error], ['error', 'mic']);
  assert.equal(S.step(err.model, { type: 'toggle' }).model.state, 'listening');
  assert.equal(S.step(S.initial(), { type: 'error', reason: 'x' }).model.state, 'off');
  const thinking = run([{ type: 'toggle' }, { type: 'transcript', text: 'a b', now: 0 }]).model;
  assert.equal(S.step(thinking, { type: 'reply', text: '  ' }).model.state, 'listening');
  assert.equal(S.step(on, { type: 'transcript', text: '  ', now: 5 }).model.state, 'listening');
});

test('a short confirmation is not dropped as an echo of a line that contains it', () => {
  const said = 'Bunun için net bir "evet" demen gerekiyor.';
  for (const word of ['Evet.', 'Evet', 'Başla.', 'Hayır', 'yes']) {
    const m = { ...S.initial(), state: 'listening', spoken: said + ' Başlayayım mı? Shall I start? yes' };
    const r = S.step(m, { type: 'transcript', text: word, now: 5000 });
    assert.equal(r.effects.some((e) => e.type === 'send'), true, word);
  }
  assert.equal(S.isEcho('Evet.', said), false);
  assert.equal(S.isEcho('Başla.', 'Başlayayım mı?'), false);
  assert.equal(S.isEcho('net bir evet demen gerekiyor', said), true);   // a real echo is still dropped
});

test('barge-in: with bargeIn the mic opens during speech and talk-over stops the reply', () => {
  const m0 = S.initial({ bargeIn: true });
  const r = run([{ type: 'toggle' }, { type: 'transcript', text: 'bugün ne var', now: 0 }, { type: 'reply', text: 'Hiçbir şey yok.' }], m0);
  assert.deepEqual(types(r).slice(-2), ['speak', 'listen']);
  const b = S.step(r.model, { type: 'barge', now: 100 });
  assert.equal(b.model.state, 'listening');
  assert.deepEqual(b.effects.map((e) => e.type), ['stop-speech']);
  assert.equal(S.micOpen(b.model, 100), true);
  // the echo drop still applies to what the open mic heard of the reply itself
  assert.equal(S.step(b.model, { type: 'transcript', text: 'hiçbir şey yok', now: 200 }).effects[0].why, 'echo');
});
test('barge-in off: no listen during speech and a barge event is ignored', () => {
  const r = run([{ type: 'toggle' }, { type: 'transcript', text: 'a b', now: 0 }, { type: 'reply', text: 'Cevap burada.' }]);
  assert.deepEqual(types(r).slice(-1), ['speak']);
  assert.deepEqual(S.step(r.model, { type: 'barge', now: 1 }).effects, []);
  assert.equal(S.step(r.model, { type: 'barge', now: 1 }).model.state, 'speaking');
});
test('barge detector needs sustained loud speech', async () => {
  const { createBargeDetector } = await import('../src/voice-vad.mjs');
  const d = createBargeDetector();
  assert.equal(d.feed(0.2, 100), false);
  assert.equal(d.feed(0.01, 100), false);   // a pause resets
  assert.equal(d.feed(0.2, 100), false);
  assert.equal(d.feed(0.2, 100), false);
  assert.equal(d.feed(0.2, 100), true);
});

test('reply-error: back to listening with auto-listen, else idle, never speaking', () => {
  const thinking = run([{ type: 'toggle' }, { type: 'transcript', text: 'bugün ne var', now: 1000 }]).model;
  const a = S.step(thinking, { type: 'reply-error', autoListen: true });
  assert.equal(a.model.state, 'listening');
  assert.ok(!types(a).includes('speak'));
  const b = S.step(thinking, { type: 'reply-error', autoListen: false });
  assert.equal(b.model.state, 'off');
  assert.equal(S.step(S.initial(), { type: 'reply-error', autoListen: true }).model.state, 'off');
});
