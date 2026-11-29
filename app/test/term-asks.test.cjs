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
const req = (tool, over = {}) => ({ tool, since: 1700000000000, detail: tool === 'Bash' ? 'ls -la' : '/tmp/x.txt', ...over });
const live = (tool, over = {}, w = {}) => ({ sid: SID, status: 'waiting', waiting: { kind: 'permission', ...req(tool, w), open: [req(tool, w)] }, ...over });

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
  assert.match(MAIN, /TA\.termAskOf\(termLive\(p, t, id\)(?:, HQ\.redact)?\)/);
  assert.match(MAIN, /TA\.planTermAnswer\(askId, answer, .*termLive\(r, t, id\)/);
  assert.match(MAIN, /if \(t && !t\.gui && op === 'answer'\) return ctlTermAnswer/);
  assert.match(MAIN, /if \(!plan\.ok\) return plan\.reason;\n\s+for \(const k of plan\.keys\) \{ t\.write\(k\)/);
});

const ID = TA.termAskId(SID, 1700000000000);

test('the ask carries the redacted, capped detail and offers Approve for one known, unguarded request', () => {
  const a = TA.termAskOf(live('Bash', {}, { detail: 'curl -H "Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz" x' }));
  assert.equal(a.allow, undefined);
  const wire = W.buildCtlAsk(a, '', require('../src/hq.js').redact);
  assert.ok(wire.detail.startsWith('curl'));
  assert.ok(!wire.detail.includes('abcdefghijklmnopqrstuvwxyz'));
  assert.equal(wire.allow, undefined);   // approvable: no flag on the wire
  assert.deepEqual(TA.planTermAnswer(ID, { decision: 'allow' }, live('Bash')), { ok: true, keys: ['1'] });
});

test('several open requests make the ask deny-only and an allow is refused', () => {
  const l = live('Bash');
  l.waiting.open = [req('Bash'), req('Edit', { since: 1700000000001 })];
  assert.equal(W.buildCtlAsk(TA.termAskOf(l)).allow, false);
  assert.equal(TA.planTermAnswer(ID, { decision: 'allow' }, l).reason, 'not-allowed');
  assert.deepEqual(TA.planTermAnswer(ID, { decision: 'deny' }, l), { ok: true, keys: ['\x1b'] });
});

test('an unknown detail, a protected path and a mail-guard ask are deny-only', () => {
  for (const l of [live('Bash', {}, { detail: '' }), live('Edit', {}, { guard: 'path' }), live('Bash', {}, { guard: 'mail' })]) {
    assert.equal(W.buildCtlAsk(TA.termAskOf(l)).allow, false);
    assert.equal(TA.planTermAnswer(ID, { decision: 'allow' }, l).reason, 'not-allowed');
    assert.equal(TA.planTermAnswer(ID, { decision: 'deny' }, l).ok, true);
  }
  // a record from an older plugin (no open list, no detail) is deny-only too
  const old = { sid: SID, status: 'waiting', waiting: { kind: 'permission', tool: 'Bash', since: 1700000000000 } };
  assert.equal(W.buildCtlAsk(TA.termAskOf(old)).allow, false);
  assert.equal(TA.planTermAnswer(ID, { decision: 'allow' }, old).reason, 'not-allowed');
});

test('main.js refuses an allow on a mail-guarded GUI ask and marks it deny-only', () => {
  assert.match(MAIN, /answer\.decision === 'allow' && ask\.kind === 'permission' && guiMailGuard\.has\(id\)\) return 'not-allowed'/);
  assert.match(MAIN, /guiMailGuard\.has\(id\) && a\.kind === 'permission' \? \{ \.\.\.a, allow: false \}/);
});

test('a Bash command with a secret or cut short goes to the phone hidden and deny-only', () => {
  const HQ = require('../src/hq.js');
  const cut = 'echo ' + 'x'.repeat(300);
  for (const [cmd, secret] of [['curl -u admin:hunter2secret https://x.test', 'hunter2secret'], ['mysql -phunter2secret db', 'hunter2secret'], ['export DB_PASSWORD="abc', 'abc'], ['curl -uadmin:hunter2 https://x', 'hunter2'], ['sshpass -p hunter2 ssh h', 'hunter2'], ['mysql --password hunter2', 'hunter2'], [cut.slice(0, 200), 'xxxx']]) {
    const l = live('Bash', {}, { detail: cmd });
    const ask = W.buildCtlAsk(TA.termAskOf(l, HQ.redact), 'P', HQ.redact);
    assert.equal(ask.detail, '(hidden)', cmd);
    assert.equal(ask.tool, 'Bash');
    assert.equal(ask.allow, false, cmd);
    assert.ok(!JSON.stringify(ask).includes(secret), cmd);
    assert.deepEqual(TA.planTermAnswer(TA.termAskOf(l, HQ.redact).id, { decision: 'allow' }, l, HQ.redact), { ok: false, reason: 'not-allowed' });
    assert.equal(TA.planTermAnswer(TA.termAskOf(l, HQ.redact).id, { decision: 'deny' }, l, HQ.redact).ok, true);
  }
  // a plain command still shows and stays approvable
  const ok = TA.termAskOf(live('Bash'), HQ.redact);
  assert.equal(ok.detail, 'ls -la');
  assert.notEqual(ok.allow, false);
});

test('ordinary flags are not redacted and stay approvable', () => {
  const HQ = require('../src/hq.js');
  for (const cmd of ['find . -perm 644', 'ssh -p 22 h', 'mkdir -p a/b']) {
    const l = live('Bash', {}, { detail: cmd });
    assert.equal(HQ.redact(cmd), cmd);
    const ask = W.buildCtlAsk(TA.termAskOf(l, HQ.redact), 'P', HQ.redact);
    assert.equal(ask.detail, cmd);
    assert.notEqual(ask.allow, false, cmd);
  }
});

const qlive = (qs, over = {}, extra = {}) => ({ sid: SID, status: 'waiting', ...over,
  waiting: { kind: 'permission', tool: 'AskUserQuestion', since: 1700000000000, ...extra, questions: qs, open: [{ tool: 'AskUserQuestion', since: 1700000000000, questions: qs }] } });
const Q1 = [{ question: 'Which db?', header: 'DB', options: [{ label: 'Postgres' }, { label: 'SQLite' }, { label: 'MySQL' }] }];
const QID = TA.termAskId(SID, 1700000000000);

test('a single-choice terminal question is listed with its options and answered by the option number', () => {
  const ask = W.buildCtlAsk(TA.termAskOf(qlive(Q1)));
  assert.equal(ask.kind, 'question');
  assert.equal(ask.terminal, true);
  assert.deepEqual(ask.questions[0].options.map((o) => o.label), ['Postgres', 'SQLite', 'MySQL']);
  assert.deepEqual(TA.planTermAnswer(QID, { answers: [{ q: 0, picks: [1] }] }, qlive(Q1)), { ok: true, keys: ['2'] });
  assert.deepEqual(TA.planTermAnswer(QID, { option: '2' }, qlive(Q1)), { ok: true, keys: ['3'] });
});

test('terminal question answers are refused when stale or unsafe', () => {
  const r = (a, l = qlive(Q1), id = QID) => TA.planTermAnswer(id, a, l);
  assert.equal(r({ answers: [{ q: 0, picks: [0] }] }, qlive(Q1, {}, { since: 5 }), TA.termAskId(SID, 1700000000001)).reason, 'stale');
  assert.equal(r({ answers: [{ q: 0, picks: [0] }] }, qlive(Q1, { status: 'busy' })).reason, 'stale');
  assert.equal(r({ answers: [{ q: 0, picks: [3] }] }).reason, 'not-allowed');      // no such option
  assert.equal(r({ answers: [{ q: 0, picks: [0, 1] }] }).reason, 'not-allowed');
  assert.equal(r({ answers: [{ q: 0, picks: [], other: 'x' }] }).reason, 'not-allowed');   // free text
  assert.equal(r({ decision: 'allow' }).reason, 'not-allowed');
  assert.equal(r({ text: 'hi' }).reason, 'not-allowed');
});

test('questions that have no safe key sequence stay on the Mac', () => {
  const none = (qs, l) => assert.deepEqual(W.buildCtlAsk(TA.termAskOf(l || qlive(qs))).questions || [], []);
  none([{ ...Q1[0], multiSelect: true }]);
  none([Q1[0], Q1[0]]);
  none([{ question: 'x', options: Array.from({ length: 9 }, (_, i) => ({ label: 'o' + i })) }]);
  none(null, { ...qlive(Q1), waiting: { ...qlive(Q1).waiting, open: [{ tool: 'AskUserQuestion', since: 1 }, { tool: 'AskUserQuestion', since: 1700000000000, questions: Q1 }] } });
  assert.equal(TA.planTermAnswer(QID, { answers: [{ q: 0, picks: [0] }] }, qlive([{ ...Q1[0], multiSelect: true }])).reason, 'not-allowed');
});
