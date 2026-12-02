// The session name shown in the window, toolbar, sidebar and board never carries machine wrappers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { promptTitle, stripPromptWrappers, PASTED_LABEL } from '../src/session-title.mjs';
import { sessionName } from '../src/studio-ux.mjs';
import { sessionNames } from '../src/studio-view.mjs';

const require = createRequire(import.meta.url);

test('a pasted_content wrapper is removed and its inner text kept', () => {
  assert.equal(promptTitle('<pasted_content id="92bf">fix the login bug</pasted_content>'), 'fix the login bug');
  assert.equal(promptTitle('please look: <pasted_content id="1">a\nb</pasted_content> thanks'), 'please look: a b thanks');
});
test('an unclosed wrapper (a cut prompt) is removed too', () => {
  assert.equal(promptTitle('<pasted_content id="92bf"> fix the login'), 'fix the login');
});
test('a machine header alone gives the fallback label; with text after it the text is used', () => {
  assert.equal(promptTitle('<pasted_content id="92bf">[Agent Office: remote order from Mac]</pasted_content>'), PASTED_LABEL);
  assert.equal(promptTitle('<pasted_content id="92bf">[Agent Office: remote order]\nrun the tests</pasted_content>'), 'run the tests');
  assert.equal(promptTitle('<pasted_content id="1"></pasted_content>', 'Custom'), 'Custom');
});
test('system-ish blocks are dropped, plain prompts and empty input are unchanged', () => {
  assert.equal(promptTitle('<system-reminder>ignore</system-reminder>do it'), 'do it');
  assert.equal(promptTitle('  hello   world '), 'hello world');
  assert.equal(promptTitle(''), '');
  assert.equal(promptTitle(null), '');
  assert.equal(stripPromptWrappers('<pasted_content id="1">a\nb</pasted_content>'), 'a\nb');
});
test('every consumer uses it: chat session info, board titles, header and sidebar names', () => {
  const RQ = require('../src/board-requests.js');
  assert.equal(RQ.titleOf('<pasted_content id="92bf">first line\nsecond</pasted_content>'), 'first line');
  assert.equal(sessionName({ prompt: '<pasted_content id="92bf"> [Agent Office: remot' }), PASTED_LABEL);
  assert.deepEqual(sessionNames([{ n: 1, title: '<pasted_content id="9">x</pasted_content>' }], 'New'), ['x']);
  const CHAT = require('../src/chat.js');
  const line = JSON.stringify({ type: 'user', message: { content: '<pasted_content id="92bf">[Agent Office: remote order]</pasted_content>' } });
  const fsm = { openSync: () => 1, closeSync() {}, readSync: (fd, buf) => buf.write(`${line}\n`) };
  assert.equal(CHAT.sessionInfo('/x.jsonl', line.length + 1, fsm).prompt, PASTED_LABEL);
});
test('the CommonJS twin gives the same answers as the ES module', () => {
  const cjs = require('../src/session-title.js');
  for (const s of ['<pasted_content id="1">a\nb</pasted_content>', '<pasted_content id="9"> [Agent Office: remot', '[Agent Office: x]\nrun it', '<system-reminder>q</system-reminder>do', '  plain  text ', '', null]) {
    assert.equal(cjs.promptTitle(s), promptTitle(s));
    assert.equal(cjs.stripPromptWrappers(s), stripPromptWrappers(s));
  }
});
