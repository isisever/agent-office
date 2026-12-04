// Regression: an unprompted turn (a background agent's task notification) ends with its own `result` that no voice
// message caused; it must not eat the voice turn. A terminal tab's voice turn settles when the tab goes idle.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createTurnQueue, replyPayload, errorReplyPayload } = require('../src/voice-say.js');
const { createTermVoice, wantsTermVoice } = require('../src/term-voice.js');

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

test('think-timeout: abandonVoice marks only the in-flight desktop voice entry silent; other marks keep their order', () => {
  const q = createTurnQueue();
  const phone = () => {};
  q.push('c1', true);            // desktop voice turn that times out
  q.push('c1', true, phone);     // a phone voice turn behind it
  q.push('c1', false);
  assert.strictEqual(q.abandonVoice('c1'), true);
  assert.strictEqual(q.pending('c1'), 3);   // nothing removed: no off-by-one
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Late.</say>' }), null);   // the late result is consumed silently
  const t = q.settleTurn('c1', { result: '<say>Phone.</say>' });
  assert.strictEqual(t.sink, phone); assert.strictEqual(t.payload.say, 'Phone.');
  assert.strictEqual(q.settleTurn('c1', { result: 'x' }), null);
  assert.strictEqual(q.pending('c1'), 0);
});

test('notices: a sub-agent-owned or still-running one starts no main turn; a say reply of ours is never swallowed', () => {
  const q = createTurnQueue();
  q.noteMessage('c1', { type: 'system', subtype: 'task_notification', owned_by_subagent: true });
  q.noteMessage('c1', { type: 'system', subtype: 'task_notification', status: 'running' });
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Mine.</say>' }).payload.say, 'Mine.');
  q.noteMessage('c1', NOTE);     // an unprompted turn that never produces a result ...
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Real.</say>' }).payload.say, 'Real.');   // ... does not swallow our <say> reply
  q.noteMessage('c1', NOTE);
  q.noteMessage('c1', { type: 'system', subtype: 'session_state_changed', state: 'idle' });   // idle with no result: the mark is cleared
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { result: 'plain' }).payload.say, 'plain');
});

test('an unprompted mark expires after 120 s without any idle event, so a say-less voice reply is not swallowed', () => {
  const real = Date.now; let t = 1000000; Date.now = () => t;
  try {
    const q = createTurnQueue();
    q.noteMessage('c1', NOTE);
    t += 121000;
    q.push('c1', true);
    assert.strictEqual(q.settleTurn('c1', { result: 'plain' }).payload.say, 'plain');
  } finally { Date.now = real; }
});

test('a notice that arrives during our turn and runs as its own turn does not settle the next voice turn', () => {
  const q = createTurnQueue();
  q.push('c1', true);
  q.noteMessage('c1', NOTE);
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Ours.</say>' }).payload.say, 'Ours.');
  q.push('c1', true);
  assert.strictEqual(q.settleTurn('c1', { result: 'notice turn result' }), null);
  assert.strictEqual(q.settleTurn('c1', { result: '<say>Next.</say>' }).payload.say, 'Next.');
});

test('terminal tab: the end of an earlier busy turn does not settle the voice turn; its own answer does', () => {
  const { tv, st, sent, advance, NEW } = harness();
  tv.start('tab', () => {});          // tab is busy with an earlier turn
  st.answer = 'EARLIER turn answer.'; st.state = 'idle'; tv.tick();   // that turn ends
  assert.strictEqual(sent.length, 0);
  st.state = 'busy'; tv.tick(); advance(3000); st.state = 'idle'; st.answer = NEW; tv.tick();
  assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0].payload.say, 'All done.');
});

test('terminal tab: a turn that finished between ticks (never seen busy) is spoken after the quiet period, a stale answer is refused', () => {
  const a = harness(); a.st.state = 'idle'; a.tv.start('tab', () => {}); a.tv.tick();
  a.st.answer = a.NEW; a.advance(7000); a.tv.tick();
  assert.strictEqual(a.sent[0].payload.say, 'All done.');
  const b = harness(); b.st.state = 'idle'; b.tv.start('tab', () => {}); b.tv.tick(); b.advance(7000); b.tv.tick();
  assert.strictEqual(b.sent[0].payload.error, true);
});

test('wiring: only a voice message to a non-GUI tab starts a terminal voice turn; main uses it and abandons on think-timeout', () => {
  assert.strictEqual(wantsTermVoice(false, { voice: true }), true);
  assert.strictEqual(wantsTermVoice(true, { voice: true }), false);
  assert.strictEqual(wantsTermVoice(false, {}), false);
  assert.strictEqual(wantsTermVoice(false, undefined), false);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /const termVoice = TERM_VOICE_MOD\.wantsTermVoice\(gui, opts\)/);
  assert.match(main, /if \(termVoice\) \{[^\n]*TERM_VOICE\.start\(id, opts\.voiceSay\)/);
  assert.match(main, /chat:abortVoice[\s\S]{0,200}voiceTurns\.abandonVoice\(String\(id\)\)/);
  assert.match(main, /voiceTurns\.noteMessage\(id, m\)/);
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
  const st = { state: 'busy', answer: 'OLD answer from before.' };
  const NEW = '<say>All done.</say> More text.';
  const sent = [];
  const tv = createTermVoice({
    stateOf: () => st.state, lastAnswer: () => st.answer, speak: (x) => replyPayload('tab', x),
    deliver: (id, sink, payload) => sent.push({ id, sink, payload: payload || errorReplyPayload(id) }), now: () => t, ...over,
  });
  return { tv, st, sent, NEW, advance: (ms) => { t += ms; } };
}

test('terminal tab: the voice turn settles on idle and the phone sink gets the spoken payload', () => {
  const { tv, st, sent, advance, NEW } = harness();
  const sink = () => {};
  st.state = 'idle'; tv.start('tab', sink);
  st.state = 'busy'; tv.tick(); assert.strictEqual(sent.length, 0);          // busy: keep waiting
  advance(5000); st.state = 'idle'; st.answer = NEW; tv.tick();
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].sink, sink);
  assert.strictEqual(sent[0].payload.say, 'All done.');
  assert.strictEqual(tv.size(), 0);
});

test('terminal tab: a say-less answer is spoken through the fallback summary', () => {
  const { tv, st, sent } = harness();
  st.state = 'idle'; tv.start('tab', () => {}); st.state = 'busy'; tv.tick();
  st.answer = 'The files are fixed. Tests pass. Extra detail follows here.'; st.state = 'idle'; tv.tick();
  assert.strictEqual(sent[0].payload.say, 'The files are fixed. Tests pass. Extra detail follows here.');
});

test('terminal tab: a later voice message replaces the pending one (earlier sink released, one reply)', () => {
  const { tv, st, sent, NEW } = harness();
  const a = () => {}; const b = () => {};
  st.state = 'idle'; tv.start('tab', a); st.state = 'busy'; tv.tick();
  tv.start('tab', b);
  assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0].sink, a); assert.strictEqual(sent[0].payload.error, true);
  st.state = 'idle'; tv.tick(); st.state = 'busy'; tv.tick(); st.state = 'idle'; st.answer = NEW; tv.tick();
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

// A say-less reply swallowed as an unprompted turn's result is spoken when the chat goes idle with our turn still queued.
const IDLE = { type: 'system', subtype: 'session_state_changed', state: 'idle' };
const NOTICE = { type: 'system', subtype: 'task_notification', status: 'completed' };
function held() {
  const q = createTurnQueue();
  q.noteMessage('c1', NOTICE);
  q.push('c1', true, () => {});
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'plain reply' }), null);
  return q;
}
test('idle flushes a held say-less voice reply', () => {
  const q = held();
  const t = q.noteMessage('c1', IDLE);
  assert.ok(t && t.payload && !t.payload.error && t.payload.say);
  assert.equal(q.noteMessage('c1', IDLE), null);
});
test('a later <say> reply wins over the held notification result (no timer)', () => {
  const q = held();
  q.noteMessage('c1', { type: 'assistant', message: { content: [] } });   // work followed: the held result was a notification's
  const t = q.settleTurn('c1', { type: 'result', result: '<say>the real reply</say>' });
  assert.ok(t && /the real reply/.test(t.payload.say));
});
test('abortTurns drops the held result', () => {
  const q = held();
  q.abortTurns('c1');
  q.push('c1', true, () => {});
  assert.equal(q.noteMessage('c1', IDLE), null);
});
test('flush runs the same notice bookkeeping as settleTurn (a notice that came during the turn becomes unprompted)', () => {
  const q = createTurnQueue();
  q.noteMessage('c1', NOTICE);
  q.push('c1', true, () => {});
  q.noteMessage('c1', NOTICE);   // second burst while our turn runs: parked in `during`... (running) 
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'plain' }), null);
  assert.ok(q.noteMessage('c1', IDLE));
  q.push('c1', true, () => {});
  const r = q.settleTurn('c1', { type: 'result', result: 'x <say>y</say>' });
  assert.ok(r && r.payload.say);   // a later <say> reply still settles our next turn
});

test('bookkeeping messages between the held result and idle keep the held reply (live CLI order: result, post_turn_summary, idle)', () => {
  const q = held();
  for (const m of [{ type: 'system', subtype: 'post_turn_summary' }, { type: 'system', subtype: 'turn_duration' }, { type: 'system', subtype: 'files_persisted' }, { type: 'rate_limit_event' }]) assert.equal(q.noteMessage('c1', m), null);
  const t = q.noteMessage('c1', IDLE);
  assert.ok(t && /plain reply/.test(t.payload.say));
});
test('a real user message after the held result drops it', () => {
  const q = held();
  q.noteMessage('c1', { type: 'user', message: { content: 'hello again' } });
  assert.equal(q.noteMessage('c1', IDLE) || null, null);
});
test('sessionEnv asks the CLI for session state events unless the user set the variable', () => {
  const A = require('../src/accounts.js');
  assert.equal(A.sessionEnv({}).CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1');
  assert.equal(A.sessionEnv({ CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '0' }).CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '0');
});

test('two background notifications after a say-less voice reply: spoken once on idle, no notification text spoken', () => {
  const q = createTurnQueue();
  q.push('c1', true, () => {});
  q.noteMessage('c1', NOTICE);   // the notice arrives during our voice turn
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'the voice reply' }), null);
  q.noteMessage('c1', NOTICE);   // a second notification turn
  assert.equal(q.noteMessage('c1', { type: 'assistant', message: { content: [] } }), null);
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'notification one summary' }), null);
  q.noteMessage('c1', NOTICE);
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'notification two summary' }), null);
  const t = q.noteMessage('c1', IDLE);
  assert.ok(t && /the voice reply/.test(t.payload.say) && !/notification/.test(t.payload.say));
  assert.equal(q.noteMessage('c1', IDLE), null);
});
test('a notice arriving after a held reply keeps it; a real user message drops it', () => {
  const q = held();
  q.noteMessage('c1', NOTICE);
  q.noteMessage('c1', { type: 'user', message: { content: 'new question' } });
  assert.equal(q.noteMessage('c1', IDLE) || null, null);
});

// review 4: the queue stays in step (pending returns to 0) whatever follows a held reply
const heldVoice = (sink1 = () => {}) => {   // a notice during the voice turn, then its say-less result: held
  const q = createTurnQueue();
  q.push('c1', true, sink1);
  q.noteMessage('c1', NOTICE);
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'v1 reply' }), null);
  return q;
};
const chain = (t) => { const l = []; for (let x = t; x; x = x.before) l.unshift(x); return l; };
test('a typed message queued behind a held reply: the held reply settles its own turn, the typed result the next', () => {
  const q = heldVoice();
  q.push('c1', false, null);
  q.noteMessage('c1', NOTICE.owned_by_subagent ? NOTICE : { type: 'system', subtype: 'post_turn_summary' });
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'notification summary' }), null);   // the owed notification turn
  const t = q.settleTurn('c1', { type: 'result', result: 'typed answer' });
  const l = chain(t);
  assert.equal(l.length, 1);
  assert.match(l[0].payload.say, /v1 reply/);
  assert.equal(q.pending('c1'), 0);
});
test('a new voice turn after the phone timed out while a reply is held: each turn gets its own reply, pending returns to 0', () => {
  const q = heldVoice();
  q.push('c1', true, () => {});
  q.settleTurn('c1', { type: 'result', result: 'notification summary' });   // the owed notification turn
  const t = q.settleTurn('c1', { type: 'result', result: '<say>v2 reply</say>' });
  const l = chain(t);
  assert.deepEqual(l.map((x) => x.payload.say), ['v1 reply', 'v2 reply']);
  assert.equal(q.pending('c1'), 0);
});
test('a say-less second voice turn is answered at idle and the queue empties', () => {
  const q = heldVoice();
  q.push('c1', true, () => {});
  q.settleTurn('c1', { type: 'result', result: 'v2 plain' });
  const l = chain(q.noteMessage('c1', IDLE));
  assert.equal(l.length, 2);
  assert.match(l[1].payload.say, /v2 plain/);
  assert.equal(q.pending('c1'), 0);
});
test('abandonVoice with a held reply: idle pops the dead turn, the next desktop voice turn gets its own <say>', () => {
  const q = createTurnQueue();
  q.push('c1', true, null);
  q.noteMessage('c1', NOTICE);
  assert.equal(q.settleTurn('c1', { type: 'result', result: 'v1 reply' }), null);
  q.abandonVoice('c1');
  assert.equal(q.noteMessage('c1', IDLE), null);   // nothing delivered for the abandoned turn
  assert.equal(q.pending('c1'), 0);
  q.push('c1', true, null);
  const t = q.settleTurn('c1', { type: 'result', result: '<say>v2 reply</say>' });
  assert.match(t.payload.say, /v2 reply/);
  assert.equal(q.pending('c1'), 0);
});
test('a <say> that is not at the start of the result is spoken whole for a voice turn', () => {
  const q = createTurnQueue();
  q.push('c1', true, () => {});
  const t = q.settleTurn('c1', { type: 'result', result: 'ok <say>the real reply</say>' });
  assert.ok(t && /the real reply/.test(t.payload.say));
  assert.equal(q.pending('c1'), 0);
});
