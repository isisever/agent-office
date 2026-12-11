// Meetings IPC (WP3): handler guard, sendItem dispatch, the ao-meet:// resolver.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const IPC = require('../src/meetings/ipc.js');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';

function setup(hq) {
  const store = fakeStore();
  const handlers = {};
  const main = { id: 'main' };
  const calls = [];
  const deps = {
    app: { getPath: () => store.root }, ipcMain: { handle: (c, f) => { handlers[c] = f; } },
    send() {}, fromWin: (e) => e === main, getState: () => ({ meetings: {} }), commit() {},
    runClaudeInput: async () => ({ err: null, stdout: '' }), A: { accountOf: () => ({}) }, OS: { jsonSchemaArgs: () => [] },
    hqDispatch: async (...a) => { calls.push(a); return hq; }, store, stt: { transcribe: async () => {} }, captureHost: null, protocol: null,
  };
  IPC.register(deps);
  store.add({ id: ID, state: 'ready', title: 'Weekly', createdAt: Date.UTC(2026, 11, 11) });
  fs.writeFileSync(path.join(store.dirOf(ID), 'analysis.json'), JSON.stringify({ action_items: [{ id: 'a1', text: 'Write the report', owner: 'Ann', at: 5 }] }));
  return { store, handlers, main, calls, call: (c, ...a) => handlers[c](main, ...a) };
}

test('handlers ignore senders that are not the main window', async () => {
  const s = setup({ id: 't1', status: 'queued' });
  assert.equal(await s.handlers['meetings:list']({ id: 'other' }), null);
  assert.equal((await s.call('meetings:list')).length, 1);
});

test('sendItem dispatches approved, without a request, and maps the result', async () => {
  const s = setup({ id: 't1', status: 'held' });
  const r = await s.call('meetings:sendItem', ID, 'a1', 'Proj');
  assert.deepEqual(r, { ok: true, taskId: 't1', status: 'held' });
  const [args, opts] = s.calls[0];
  assert.deepEqual(opts, { approved: true, consentGiven: true });
  assert.equal('request' in args, false);
  assert.equal(args.type, 'feature');
  assert.match(args.task, /^Task from the meeting "Weekly" \(2026-12-11\)\. Item .*"Write the report"\. Owner: Ann\./);
  assert.equal(s.store.get(ID).sentItems.a1.taskId, 't1');
});

test('sendItem maps rejected to ok:false', async () => {
  const s = setup({ id: 't2', status: 'rejected' });
  assert.deepEqual(await s.call('meetings:sendItem', ID, 'a1', 'Proj'), { ok: false, reason: 'rejected' });
  assert.deepEqual(await s.call('meetings:sendItem', ID, 'nope', 'Proj'), { ok: false, reason: 'unknown-item' });
});

test('ao-meet resolver rejects bad ids and channels and honours Range', () => {
  const s = setup({});
  fs.writeFileSync(path.join(s.store.dirOf(ID), 'mic.wav'), Buffer.alloc(1000, 1));
  const R = (u, r) => IPC.resolveAudio(u, r, s.store);
  assert.equal(R(`ao-meet://${ID}/mic`).status, 200);
  assert.equal(R(`ao-meet://${ID}/meta.json`).status, 404);
  assert.equal(R(`ao-meet://${ID}/..%2Fmic`).status, 404);
  assert.equal(R('ao-meet://..:x/mic').status >= 400, true);
  assert.equal(R('ao-meet://m-20261211-100000-zzzz/mic').status, 404);
  assert.equal(R(`ao-meet://${ID}/system`).status, 404);
  const part = R(`ao-meet://${ID}/mic`, 'bytes=100-199');
  assert.deepEqual([part.status, part.headers['Content-Range'], part.headers['Content-Length']], [206, 'bytes 100-199/1000', '100']);
  assert.equal(R(`ao-meet://${ID}/mic`, 'bytes=-50').headers['Content-Range'], 'bytes 950-999/1000');
  assert.equal(R(`ao-meet://${ID}/mic`, 'bytes=5000-').status, 416);
});

test('audioUrl only for known meetings and channels', async () => {
  const s = setup({});
  assert.equal(await s.call('meetings:audioUrl', ID, 'mic'), `ao-meet://${ID}/mic`);
  assert.equal(await s.call('meetings:audioUrl', ID, '../x'), null);
});

test('sendItem twice returns the first dispatch and does not dispatch again', async () => {
  const s = setup({ id: 't1', status: 'held' });
  await s.call('meetings:sendItem', ID, 'a1', 'Proj');
  const r = await s.call('meetings:sendItem', ID, 'a1', 'Proj');
  assert.deepEqual(r, { ok: true, taskId: 't1', status: 'held' });
  assert.equal(s.calls.length, 1);
});

test('remove deletes a stranded upload (uploading, no open session)', async () => {
  const s = setup({ id: 't1', status: 'held' });
  const PID = 'p-00000000-1234-1234-1234-123456789abc';
  s.store.add({ id: PID, state: 'uploading', createdAt: 1 });
  assert.deepEqual(await s.call('meetings:remove', PID), { ok: true });
  assert.equal(s.store.get(PID), null);
});

test('two concurrent sends of one item dispatch once; different items both keep their sentItems', async () => {
  const s = setup({ id: 't1', status: 'held' });
  fs.writeFileSync(path.join(s.store.dirOf(ID), 'analysis.json'), JSON.stringify({ action_items: [{ id: 'a1', text: 'One', owner: 'Ann', at: 1 }, { id: 'a2', text: 'Two', owner: 'Bo', at: 2 }] }));
  const [r1, r2, r3] = await Promise.all([s.call('meetings:sendItem', ID, 'a1', 'Proj'), s.call('meetings:sendItem', ID, 'a1', 'Proj'), s.call('meetings:sendItem', ID, 'a2', 'Proj')]);
  assert.equal(r1.ok && r2.ok && r3.ok, true);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(Object.keys(s.store.get(ID).sentItems).sort(), ['a1', 'a2']);
});
