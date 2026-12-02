// The session name shown in the window, toolbar, sidebar and board never carries machine wrappers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { promptTitle, stripPromptWrappers, displayTitle, storedTitle, wrapperOnly } from '../src/session-title.mjs';
import { sessionName } from '../src/studio-ux.mjs';
import { sessionNames } from '../src/studio-view.mjs';

const require = createRequire(import.meta.url);
const LABEL = 'Pasted text';

test('a pasted_content wrapper is removed and its inner text kept', () => {
  assert.equal(promptTitle('<pasted_content id="92bf">fix the login bug</pasted_content>'), 'fix the login bug');
  assert.equal(promptTitle('please look: <pasted_content id="1">a\nb</pasted_content> thanks'), 'please look: a b thanks');
});
test('an unclosed wrapper (a cut prompt) is removed too', () => {
  assert.equal(promptTitle('<pasted_content id="92bf"> fix the login'), 'fix the login');
});
test('a machine header alone gives nothing; with text after it the text is used', () => {
  assert.equal(promptTitle('<pasted_content id="92bf">[Agent Office: remote order from Mac]</pasted_content>'), '');
  assert.equal(promptTitle('<pasted_content id="92bf">[Agent Office: remote order]\nrun the tests</pasted_content>'), 'run the tests');
  assert.equal(promptTitle('<pasted_content id="1"></pasted_content>'), '');
});
test('the header stops at its own line and survives ] inside a device name', () => {
  assert.equal(promptTitle('[Agent Office: remote order from Mac [2]] run it'), 'run it');
  assert.equal(promptTitle('[Agent Office: remot\nnext line stays'), 'next line stays');
  assert.equal(promptTitle('[Agent Office: x] keep [this] bracket'), 'keep [this] bracket');
});
test('system-ish blocks are dropped, plain prompts and empty input are unchanged', () => {
  assert.equal(promptTitle('<system-reminder>ignore</system-reminder>do it'), 'do it');
  assert.equal(promptTitle('  hello   world '), 'hello world');
  assert.equal(promptTitle(''), '');
  assert.equal(promptTitle(null), '');
  assert.equal(stripPromptWrappers('<pasted_content id="1">a\nb</pasted_content>'), 'a\nb');
});
test('the display layer labels a wrapper-only prompt; storage keeps it raw so the session still lists', () => {
  const raw = '<pasted_content id="92bf">[Agent Office: remote order]</pasted_content>';
  assert.equal(wrapperOnly(raw), true);
  assert.equal(wrapperOnly('hello'), false);
  assert.equal(wrapperOnly('  '), false);
  assert.equal(displayTitle(raw, LABEL), LABEL);
  assert.equal(displayTitle('hello', LABEL), 'hello');
  assert.equal(displayTitle('', LABEL), '');
  assert.equal(storedTitle(raw), raw);
  assert.equal(storedTitle('<pasted_content id="1">x</pasted_content>'), 'x');
});
test('every consumer uses it: chat session info, board, header and sidebar names', () => {
  const RQ = require('../src/board-requests.js');
  assert.equal(RQ.titleOf('<pasted_content id="92bf">first line\nsecond</pasted_content>'), 'first line');
  assert.equal(sessionName({ prompt: '<pasted_content id="92bf"> [Agent Office: remot' }), '');
  assert.equal(sessionName({ prompt: '<pasted_content id="92bf"> [Agent Office: remot' }, 80, LABEL), LABEL);
  const CHAT = require('../src/chat.js');
  const raw = '<pasted_content id="92bf">[Agent Office: remote order]</pasted_content>';
  const line = JSON.stringify({ type: 'user', message: { content: raw } });
  const fsm = { openSync: () => 1, closeSync() {}, readSync: (fd, buf) => buf.write(`${line}\n`) };
  assert.equal(CHAT.sessionInfo('/x.jsonl', line.length + 1, fsm).prompt, raw);   // no English label is persisted
  const BM = require('../src/board-model.js');
  const sid = '11111111-2222-4333-8444-555555555555';
  const store = BM.loadStore({ chats: [{ sessionId: sid, title: '<pasted_content id="9">saved card</pasted_content>' }] });
  assert.equal(store.chats[0].title, 'saved card');   // a card saved before titles were cleaned
});
test('two sessions with wrapper-only titles still get numbered names', () => {
  const w = '<pasted_content id="1">[Agent Office: x]</pasted_content>';
  assert.deepEqual(sessionNames([{ n: 1, title: w }, { n: 2, title: '' }], 'New'), ['New 1', 'New 2']);
  assert.deepEqual(sessionNames([{ n: 1, title: w }, { n: 2, title: 'real' }], 'New', LABEL), [LABEL, 'real']);
  assert.deepEqual(sessionNames([{ n: 1, title: '<pasted_content id="9">x</pasted_content>' }], 'New'), ['x']);
});
test('the CommonJS twin gives the same answers as the ES module', () => {
  const cjs = require('../src/session-title.js');
  const samples = [
    '<pasted_content id="1">a\nb</pasted_content>', '<pasted_content id="9"> [Agent Office: remot', '[Agent Office: x]\nrun it',
    '<system-reminder>q</system-reminder>do', '  plain  text ', '', null,
    '<pasted_content id="1">one</pasted_content> mid <pasted_content id="2">two</pasted_content>',   // multiple blocks
    'before <pasted_content id="1">inside</pasted_content> after',                                 // text around a block
    'x <pasted_content id="1">never closed', '</pasted_content> stray close',                      // unclosed / stray tags
    '[Agent Office: remote order from Mac [2]] run it', `<pasted_content id="1">${'long '.repeat(20000)}</pasted_content>`,
  ];
  for (const s of samples) {
    assert.equal(cjs.promptTitle(s), promptTitle(s));
    assert.equal(cjs.stripPromptWrappers(s), stripPromptWrappers(s));
    assert.equal(cjs.displayTitle(s, LABEL), displayTitle(s, LABEL));
    assert.equal(cjs.storedTitle(s), storedTitle(s));
    assert.equal(cjs.wrapperOnly(s), wrapperOnly(s));
  }
  assert.equal(promptTitle(samples[7]), 'one mid two');
  assert.equal(promptTitle(samples[8]), 'before inside after');
});
