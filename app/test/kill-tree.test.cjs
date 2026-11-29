'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { killTree, taskkillArgs } = require('../src/kill-tree.js');

test('taskkill arguments end the pid and its tree', () => {
  assert.deepEqual(taskkillArgs(42), ['/pid', '42', '/T', '/F']);
});

test('win32: taskkill via execFile (no shell), never the process group', () => {
  const calls = [];
  const exec = (file, args, opts) => { calls.push({ file, args, opts }); return { on() {} }; };
  const killGroup = () => assert.fail('no process group on Windows');
  assert.equal(killTree({ pid: 7, kill: () => assert.fail('child.kill not needed') }, { platform: 'win32', exec, killGroup }), 'taskkill');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'taskkill');
  assert.deepEqual(calls[0].args, ['/pid', '7', '/T', '/F']);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.shell, undefined);
});

test('win32: a failing exec falls back to child.kill', () => {
  let killed = '';
  const exec = () => { throw new Error('ENOENT'); };
  assert.equal(killTree({ pid: 7, kill: (s) => { killed = s; } }, { platform: 'win32', exec, signal: 'SIGKILL' }), 'child');
  assert.equal(killed, 'SIGKILL');
});

for (const platform of ['darwin', 'linux']) {
  test(`${platform}: the negative pid reaches the process group, exec is not used`, () => {
    const sent = [];
    const exec = () => assert.fail('no taskkill on POSIX');
    assert.equal(killTree({ pid: 9 }, { platform, exec, signal: 'SIGTERM', killGroup: (p, s) => sent.push([p, s]) }), 'group');
    assert.deepEqual(sent, [[-9, 'SIGTERM']]);
  });
}

test('POSIX: a group kill that throws falls back to child.kill; no pid or no child is safe', () => {
  let killed = '';
  const child = { pid: 9, kill: (s) => { killed = s; } };
  assert.equal(killTree(child, { platform: 'linux', killGroup: () => { throw new Error('ESRCH'); }, signal: 'SIGKILL' }), 'child');
  assert.equal(killed, 'SIGKILL');
  assert.equal(killTree({ kill: (s) => { killed = 'nopid-' + s; } }, { platform: 'win32', signal: 'SIGKILL' }), 'child');
  assert.equal(killed, 'nopid-SIGKILL');
  assert.equal(killTree(null), 'none');
});
