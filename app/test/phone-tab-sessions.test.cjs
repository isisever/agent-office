'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { collectOpen, openSessionRows } = require('../src/ctl-sessions.js');

const IDS = ['p1', 'p1:2', 'p1:3'];

test('three terminal tabs of one project all reach the list sent to the phone', () => {
  const sids = { p1: 's-one', 'p1:2': 's-two', 'p1:3': 's-three' };
  const open = collectOpen(IDS, (pid) => ({ sid: sids[pid], busy: pid === 'p1:2', title: `tab ${pid}` }), 'p1');
  assert.equal(open.length, 3);
  const rows = openSessionRows(open);
  assert.deepEqual(rows.map((r) => r.sid), ['s-one', 's-two', 's-three']);
  assert.equal(rows[0].main, true);
  assert.equal(rows.filter((r) => r.main).length, 1);
  assert.equal(rows.find((r) => r.sid === 's-two').running, true);
});

test('a tab that is closed or has no session yet is skipped without hiding the others', () => {
  const open = collectOpen(IDS, (pid) => (pid === 'p1:2' ? null : { sid: pid === 'p1' ? '' : 's-three' }), 'p1');
  assert.deepEqual(open.map((o) => o.pid), ['p1:3']);
});

test('main.js resolves a session for every tab, not only the main one', () => {
  const src = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const fn = src.slice(src.indexOf('function ctlOpenSessions'), src.indexOf('function ctlProjSessions'));
  assert.ok(/CTLS\.collectOpen\(/.test(fn) && /chatSession\(pid,/.test(fn));
  assert.ok(!/pid === projectId \? chatSession/.test(fn), 'the pid-file fallback must not be main-only');
});

test('the phone shows "just now" for times near or ahead of now', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../ios/AgentOfficeRemote/Theme.swift'), 'utf8');
  assert.ok(/timeIntervalSinceNow > -5 \{ return String\(localized: "Just now"\)/.test(src));
  const tr = fs.readFileSync(path.join(__dirname, '../../ios/AgentOfficeRemote/tr.lproj/Localizable.strings'), 'utf8');
  assert.ok(/"Just now" = "şimdi";/.test(tr));
});
