// Phone project screen: open tabs are never dropped for lack of a live session id, and rows carry chat titles.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const CTLS = require('../src/ctl-sessions');

test('a tab without a live session id falls back to the saved one and is listed', () => {
  const sid = CTLS.tabSessionId('', null, undefined, 'saved-1');
  assert.equal(sid, 'saved-1');
  assert.equal(CTLS.tabSessionId('live-1', 'saved-1'), 'live-1');
  assert.equal(CTLS.tabSessionId('', null), '');
  const rows = CTLS.projectRows([{ sid, title: 'Fix login', main: false, busy: false }]);
  assert.deepEqual(rows.map((r) => [r.sid, r.title]), [['saved-1', 'Fix login']]);
});

test('chat title: the name, then the transcript title or prompt, then the fallback', () => {
  assert.equal(CTLS.chatTitle('s', { s: 'Mine' }, { title: 'T' }, 'folder'), 'Mine');
  assert.equal(CTLS.chatTitle('s', {}, { prompt: 'do it' }, 'folder'), 'do it');
  assert.equal(CTLS.chatTitle('s', {}, null, 'folder'), 'folder');
});

test('main.js uses the fallback chain and the chat titles for open and closed rows', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /CTLS\.tabSessionId\(.*lastSid\.get\(pid\)/);
  assert.match(src, /CTLS\.chatTitle\(x\.sessionId, names, info\.get\(x\.sessionId\), x\.title\)/);
});
