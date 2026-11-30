'use strict';
// v3.190 phone asks: the full ctl-ask payload (every question, multiSelect, descriptions), the per-question ctl-answer
// shape, strict bounds, backward compatibility with old phones, and HQ / staff / desk-tab inclusion in the host list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../src/link-wire.js');
const MAIN = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const LINK = fs.readFileSync(path.join(__dirname, '..', 'src', 'link.js'), 'utf8');

const opts = (n) => Array.from({ length: n }, (_, i) => ({ label: `Option ${i}`, description: `Why ${i}` }));
const QUESTION_ASK = { id: 'k1', kind: 'question', name: 'AskUserQuestion', tool: 'AskUserQuestion', detail: '', since: 5, questions: [
  { question: 'Which database?', header: 'DB', multiSelect: false, options: opts(3) },
  { question: 'Which extras?', header: 'Extras', multiSelect: true, options: opts(4) },
] };
const wire = (ask) => W.validateCtl({ t: 'ctl-ask', seq: 1, project: 'p1', ask });
const answer = (a) => W.validateCtl({ t: 'ctl-answer', id: 'a', project: 'p1', askId: 'k1', answer: a });

test('buildCtlAsk: every question with header, text, options, descriptions and multiSelect survives the cleaner', () => {
  const ask = wire(W.buildCtlAsk(QUESTION_ASK, 'Proj · Desk')).ask;
  assert.equal(ask.where, 'Proj · Desk');
  assert.equal(ask.questions.length, 2);
  assert.deepEqual(ask.questions.map((q) => [q.q, q.header, q.multi, q.options.length]), [['Which database?', 'DB', false, 3], ['Which extras?', 'Extras', true, 4]]);
  assert.deepEqual(ask.questions[0].options[1], { key: '1', i: 1, label: 'Option 1', desc: 'Why 1' });
  assert.deepEqual(ask.options.map((o) => o.label), ['Option 0', 'Option 1', 'Option 2']);   // legacy first-question options
});

test('buildCtlAsk: a permission prompt carries tool and a redacted short command, no questions', () => {
  const ask = wire(W.buildCtlAsk({ id: 'k2', kind: 'permission', name: 'Bash', detail: 'curl -H secret123 x', since: 1 }, 'P', (s) => s.replace('secret123', '[x]'))).ask;
  assert.equal(ask.tool, 'Bash');
  assert.equal(ask.detail, 'curl -H [x] x');
  assert.equal(ask.questions, undefined);
});

test('cleanCtlAsk limits: 4 questions, 8 options, bounded text; bad questions dropped', () => {
  const big = { askId: 'k', kind: 'question', at: 1, detail: 'd'.repeat(3000), where: 'w'.repeat(300), questions: Array.from({ length: 6 }, (_, i) => ({ q: `Q${i}`.padEnd(900, 'x'), header: 'h'.repeat(200), multi: true,
    options: Array.from({ length: 12 }, (_, j) => ({ key: `o${j}`, label: 'l'.repeat(400), desc: 'd'.repeat(900) })) })).concat([{ q: '', options: [] }, { q: 'no options', options: [] }, null]) };
  const a = wire(big).ask;
  assert.equal(a.questions.length, 4);
  assert.equal(a.questions[0].options.length, 8);
  assert.ok(a.questions[0].q.length <= 500 && a.questions[0].header.length <= 60);
  assert.ok(a.questions[0].options[0].label.length <= 120 && a.questions[0].options[0].desc.length <= 300);
  assert.ok(a.detail.length <= 600 && a.where.length <= 120);
  assert.equal(wire({ askId: 'k', kind: 'question', at: 1, questions: [{ q: 'x', options: [{ key: 'bad key!', label: 'l' }] }] }).ask.questions, undefined);
});

test('ctl-answer answers: per-question picks plus Other, strictly bounded', () => {
  const good = { answers: [{ q: 0, picks: [1] }, { q: 1, picks: [0, 2], other: 'extra' }] };
  assert.deepEqual(answer(good).answer, good);
  assert.ok(answer({ answers: [{ q: 0, picks: [], other: 'only typed' }] }));
  assert.equal(answer({ answers: [] }), null);
  assert.equal(answer({ answers: Array.from({ length: 5 }, (_, i) => ({ q: i % 4, picks: [] })) }), null);
  assert.equal(answer({ answers: [{ q: 4, picks: [] }] }), null);
  assert.equal(answer({ answers: [{ q: 0, picks: [8] }] }), null);
  assert.equal(answer({ answers: [{ q: 0, picks: Array(9).fill(0) }] }), null);
  assert.equal(answer({ answers: [{ q: 0, picks: [0] }, { q: 0, picks: [1] }] }), null);
  assert.equal(answer({ answers: [{ q: 0, other: 'x'.repeat(2001) }] }), null);
  assert.equal(answer({ answers: [{ q: 0, picks: ['a'] }] }), null);
  assert.equal(answer({ answers: [{ q: 0 }], text: 'x' }), null);   // still exactly one key
});

test('ctlAnswersOf builds the desktop answers map: typed Other wins, multiSelect joins, single takes one, all required', () => {
  const sel = (answers) => W.ctlAnswersOf(QUESTION_ASK, answers);
  assert.deepEqual(sel([{ q: 0, picks: [2] }, { q: 1, picks: [0, 3] }]), { 'Which database?': 'Option 2', 'Which extras?': 'Option 0, Option 3' });
  assert.deepEqual(sel([{ q: 0, picks: [1], other: ' mine ' }, { q: 1, picks: [], other: 'x' }]), { 'Which database?': 'mine', 'Which extras?': 'x' });
  assert.equal(sel([{ q: 0, picks: [0, 1] }, { q: 1, picks: [1] }])['Which database?'], 'Option 0');   // radio: one only
  assert.equal(sel([{ q: 0, picks: [1] }]), null);                 // second question missing
  assert.equal(sel([{ q: 0, picks: [9] }, { q: 1, picks: [1] }]), null);   // unknown option, nothing typed
  assert.equal(W.ctlAnswersOf({ questions: [] }, []), null);
});

test('backward compatible: an old phone plain decision / option / text still validates and ctlOp keeps its paths', () => {
  assert.deepEqual(answer({ decision: 'allow' }).answer, { decision: 'allow' });
  assert.deepEqual(answer({ option: '1' }).answer, { option: '1' });
  assert.deepEqual(answer({ text: 'hi' }).answer, { text: 'hi' });
  assert.equal(answer({ decision: 'allow', answers: [{ q: 0 }] }), null);
  // an ask without questions still validates for old payloads
  assert.ok(wire({ askId: 'k', kind: 'permission', at: 1, tool: 'Bash', detail: 'ls' }));
});

test('HQ, personal workspace and desk-tab asks are listed (labeled) and answerable; sends stay limited', () => {
  const list = MAIN.slice(MAIN.indexOf('function ctlAskList('), MAIN.indexOf('let ctlAsksSink'));
  assert.match(list, /if \(!t\.gui\) \{/);   // terminal tabs are handled in their own branch (term-asks.test.cjs)
  assert.doesNotMatch(list, /\.hq|staffOwner|HQ_ID|p\.tab \|\|/);
  assert.match(list, /ctlWhere\(p\)/);
  assert.match(MAIN, /memberById\(p\.tab\.staffId\)\?\.name[^\n]*\[p\.project\.name|\[p\.project\.name, p\.tab \? \(memberById\(p\.tab\.staffId\)\?\.name/);
  const op = MAIN.slice(MAIN.indexOf('function ctlOp('), MAIN.indexOf('/** One immediate attempt'));
  assert.match(op, /op !== 'answer' && \(\(r\.tab && !viaSid\) \|\| r\.project\.hq \|\| r\.project\.staffOwner/);
  assert.match(LINK, /m\.project\.includes\(':'\) && m\.t !== 'ctl-answer'/);
});

test('question and option indexes: the wire carries original indexes (i) so dropped empty entries cannot shift a phone answer', () => {
  const ask = { id: 'a1', kind: 'question', since: 1, questions: [
    { question: '', options: [{ label: 'x' }] },
    { question: 'Pick one', multiSelect: false, options: [{ label: '' }, { label: 'Red' }, { label: 'Blue' }] },
  ] };
  const wire = W.buildCtlAsk(ask);
  assert.equal(wire.questions.length, 1);
  assert.equal(wire.questions[0].i, 1);
  assert.deepEqual(wire.questions[0].options.map((o) => o.i), [1, 2]);
  // the phone sends the carried indexes back; the host maps them onto the raw ask
  assert.deepEqual(W.ctlAnswersOf(ask, [{ q: 1, picks: [2] }]), { 'Pick one': 'Blue' });
  // an old phone without `i` still gets a position fallback on the wire
  const plain = W.buildCtlAsk({ id: 'a2', kind: 'question', since: 1, questions: [{ question: 'Q', options: [{ label: 'A' }, { label: 'B' }] }] });
  assert.deepEqual([plain.questions[0].i, ...plain.questions[0].options.map((o) => o.i)], [0, 0, 1]);
});
