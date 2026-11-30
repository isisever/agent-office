'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { sessionRows, freshPlan } = require('../src/ctl-sessions.js');
const W = require('../src/link-wire.js');
const { createCtlQueue, serializeQueue, loadQueue } = require('../src/ctl-queue.js');

test('an open but idle tab is listed under Recent (running false), a live turn is running', () => {
  const recent = [{ id: 'old1', title: 'Old' }];
  const idle = sessionRows({ main: 'cur', mainTitle: 'Current', busy: false, recent });
  assert.equal(idle[0].running, false);
  assert.equal(idle[0].main, true);
  assert.equal(sessionRows({ main: 'cur', busy: true, recent })[0].running, true);
  assert.ok(sessionRows({ main: 'cur', busy: true, recent }).slice(1).every((s) => !s.running));
});

test('main.js derives running from the turn, not from the tab existing', () => {
  const src = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const fn = src.slice(src.indexOf('function ctlProjSessions'), src.indexOf("ipcMain.handle('chat:sessions'"));
  assert.ok(!/running:\s*Boolean\(t\)/.test(fn), 'running must not be Boolean(t)');
  assert.ok(/CTLS\.sessionRows\(/.test(fn) && /isTurnBusy|guiTurn/.test(fn));
});

test('a fresh phone message starts a new session; without the flag it is typed into the current one', () => {
  assert.equal(freshPlan({ fresh: true, hasTab: true, idle: true }), 'start');
  assert.equal(freshPlan({ fresh: true, hasTab: false, idle: false }), 'start');
  assert.equal(freshPlan({ fresh: true, hasTab: true, idle: false }), 'wait');   // never replaces a running turn
  assert.equal(freshPlan({ fresh: false, hasTab: true, idle: true }), 'normal');
});

test('the wire keeps the fresh flag of ctl-send and drops anything else', () => {
  const ok = W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi', fresh: true });
  assert.equal(ok.fresh, true);
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi', fresh: 'yes' }).fresh, undefined);
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi' }).fresh, undefined);
});

test('the queue hands the fresh flag to the attempt, and a waiting fresh message stays fresh', () => {
  const seen = [];
  let busy = true;
  const q = createCtlQueue({ attempt: (k, text, meta) => { if (busy) return 'wait'; seen.push([text, meta?.fresh]); return 'ok'; } });
  assert.equal(q.submit('p1', 'first', { fresh: true }), 'queued');
  busy = false;
  q.drain();
  assert.deepEqual(seen, [['first', true]]);
});

test('a queued fresh message keeps fresh across an app restart; plain ones stay plain', () => {
  const q = createCtlQueue({ attempt: () => 'wait' });
  q.submit('p1', 'new one', { fresh: true });
  q.submit('p2', 'plain', {});
  const raw = serializeQueue(q.snapshot());
  const seen = [];
  const q2 = createCtlQueue({ attempt: (k, text, meta) => { seen.push([text, meta?.fresh === true]); return 'ok'; } });
  q2.restore(loadQueue(raw, Date.now()));
  q2.drain();
  assert.deepEqual(seen.sort(), [['new one', true], ['plain', false]]);
});
