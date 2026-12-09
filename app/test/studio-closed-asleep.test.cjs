'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { asleepShown, listSessions } = require('../src/studio.js');

const project = { id: 'a', name: 'A', dir: '/x' };
const rows = (status) => listSessions({ projects: [project], status: [status], recent: [] })[0];

test('a sleeping tab that holds a session shows the moon', () => {
  assert.equal(asleepShown({ isAsleep: true, hasSession: true }), true);
  assert.equal(asleepShown({ isAsleep: true }), true);   // unknown: trusted
});

test('closed beats idle: an emptied (closed) tab that sleeps without a session shows no moon', () => {
  assert.equal(asleepShown({ isAsleep: true, hasSession: false }), false);
  assert.equal(asleepShown({ isAsleep: false, hasSession: true }), false);
  assert.equal(asleepShown(undefined), false);
});

test('listSessions: the main row of a closed session is not asleep; an open sleeping tab is', () => {
  const closed = rows({ id: 'a', isRunning: false, isAsleep: true, hasSession: false, tabs: [] });
  assert.equal(closed.running[0].isAsleep, false);
  const idle = rows({ id: 'a', isRunning: false, isAsleep: true, hasSession: true, tabs: [] });
  assert.equal(idle.running[0].isAsleep, true);
});

test('a later status poll cannot revive a closed row: the flag follows the session, not the asleep entry', () => {
  for (let i = 0; i < 3; i++) assert.equal(rows({ id: 'a', isAsleep: true, hasSession: false, tabs: [] }).running[0].isAsleep, false);
});
