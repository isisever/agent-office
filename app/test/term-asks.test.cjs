'use strict';
// Phone asks for terminal (pty) tabs: listing from the hook + pid-file signal and answering with keys only while the prompt is open.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const TA = require('../src/term-asks.js');
const W = require('../src/link-wire.js');
const MAIN = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

const SID = '11111111-2222-3333-4444-555555555555';
const live = (tool, over = {}) => ({ sid: SID, status: 'waiting', waiting: { kind: 'permission', tool, since: 1700000000000 }, ...over });

test('a tab is listed only while the pid file says waiting AND the hook record has a permission', () => {
  assert.equal(TA.termAskOf(live('Bash')).tool, 'Bash');
  assert.equal(TA.termAskOf(live('Bash', { status: 'busy' })), null);
  assert.equal(TA.termAskOf(live('Bash', { waiting: null })), null);
  assert.equal(TA.termAskOf(live('Bash', { sid: '' })), null);
  assert.equal(TA.termAskOf(null), null);
});

test('listed payload is the GUI wire shape, marked terminal, with a valid id', () => {
  const ask = W.validateCtl({ t: 'ctl-ask', seq: 1, project: 'p1', ask: W.buildCtlAsk(TA.termAskOf(live('Bash')), 'Proj · Tab 2') }).ask;
  assert.equal(ask.kind, 'permission');
  assert.equal(ask.tool, 'Bash');
  assert.equal(ask.terminal, true);
  assert.equal(ask.where, 'Proj · Tab 2');
  assert.equal(ask.askId, TA.termAskId(SID, 1700000000000));
  const q = W.buildCtlAsk(TA.termAskOf(live('AskUserQuestion')));
  assert.equal(q.kind, 'question');
  assert.equal(q.terminal, true);
  assert.equal(W.buildCtlAsk(TA.termAskOf(live('ExitPlanMode'))).kind, 'plan');
  assert.equal(W.buildCtlAsk({ id: 'g1', kind: 'permission', since: 1 }).terminal, undefined);   // a GUI ask is unchanged
});

test('allow sends 1, deny sends Esc, for the same open prompt', () => {
  const id = TA.termAskId(SID, 1700000000000);
  assert.deepEqual(TA.planTermAnswer(id, { decision: 'allow' }, live('Bash')), { ok: true, keys: ['1'] });
  assert.deepEqual(TA.planTermAnswer(id, { decision: 'deny' }, live('Bash')), { ok: true, keys: ['\x1b'] });
});

test('prompt already gone or replaced: no keystrokes', () => {
  const id = TA.termAskId(SID, 1700000000000);
  for (const l of [live('Bash', { status: 'busy' }), live('Bash', { status: 'idle' }), live('Bash', { waiting: null }), null,
    live('Bash', { waiting: { kind: 'permission', tool: 'Bash', since: 1700000000001 } }), live('Bash', { sid: 'other-session' })]) {
    assert.deepEqual(TA.planTermAnswer(id, { decision: 'allow' }, l), { ok: false, reason: 'stale' });
  }
});

test('questions, plans, typed text and choices are never typed into the terminal', () => {
  const q = TA.termAskId(SID, 1700000000000);
  assert.equal(TA.planTermAnswer(q, { decision: 'allow' }, live('AskUserQuestion')).reason, 'not-allowed');
  assert.equal(TA.planTermAnswer(q, { decision: 'allow' }, live('ExitPlanMode')).reason, 'not-allowed');
  assert.equal(TA.planTermAnswer(q, { text: 'no' }, live('Bash')).reason, 'not-allowed');
  assert.equal(TA.planTermAnswer(q, { option: '0' }, live('Bash')).reason, 'not-allowed');
  assert.equal(TA.planTermAnswer(q, { answers: [{ q: 0, picks: [0] }] }, live('Bash')).reason, 'not-allowed');
});

test('main.js lists terminal tabs and writes keys only through the fresh check', () => {
  assert.match(MAIN, /TA\.termAskOf\(termLive\(p, t, id\)\)/);
  assert.match(MAIN, /TA\.planTermAnswer\(askId, answer, .*termLive\(r, t, id\)/);
  assert.match(MAIN, /if \(t && !t\.gui && op === 'answer'\) return ctlTermAnswer/);
  assert.match(MAIN, /if \(!plan\.ok\) return plan\.reason;\n\s+for \(const k of plan\.keys\) \{ t\.write\(k\)/);
});
