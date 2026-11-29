// Finding 6: a Graph /send that fails or times out may still have sent the mail. Fake fetch only: no network, no real mail.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const GRAPH = require('../src/mail/graph.js');
const MST = require('../src/mail/store.js');

const reply = { to: ['a@example.com'], cc: [], subject: 's', body: 'b', replyToId: 'AAMkAGI2THVSAAA=' };
const res = (status, json = {}) => ({ status, json: async () => json });

/** A fake fetch that answers by "METHOD suffix" and records every call. */
function fake(handlers) {
  const calls = [];
  const fn = async (url, opts) => {
    const key = `${opts.method} ${url.replace('https://graph.microsoft.com/v1.0', '').replace(/\/messages\/[^/]+/, '/messages/ID')}`;
    calls.push(key);
    const h = handlers[key];
    if (!h) throw new Error(`unexpected ${key}`);
    return typeof h === 'function' ? h() : h;
  };
  return { fn, calls };
}
const okReply = { 'POST /me/messages/ID/createReply': res(201, { id: 'DRAFT1' }), 'PATCH /me/messages/ID': res(200) };

test('/send failing after the draft exists: no DELETE, flagged send-unknown', async () => {
  for (const send of [res(500, { error: { message: 'boom' } }), res(400), () => { throw new Error('timeout'); }]) {
    const f = fake({ ...okReply, 'POST /me/messages/ID/send': send, 'DELETE /me/messages/ID': res(204) });
    await assert.rejects(GRAPH.sendDraft(f.fn, 't', reply), (e) => e.message === 'send-unknown' && e.unknown === true);
    assert.ok(!f.calls.some((c) => c.startsWith('DELETE')), 'the draft is kept');
    assert.equal(f.calls.filter((c) => c.endsWith('/send')).length, 1, 'no automatic retry');
  }
});

test('a failure before /send still deletes the orphan draft and is not unknown', async () => {
  const f = fake({ ...okReply, 'PATCH /me/messages/ID': res(500), 'DELETE /me/messages/ID': res(204) });
  await assert.rejects(GRAPH.sendDraft(f.fn, 't', reply), (e) => e.message === 'graph' && !e.unknown);
  assert.ok(f.calls.includes('DELETE /me/messages/ID'));
});

test('sendMail: a timeout or 5xx is unknown, a 4xx is a definite refusal', async () => {
  const plain = { to: ['a@example.com'], cc: [], subject: 's', body: 'b' };
  await assert.rejects(GRAPH.sendDraft(fake({ 'POST /me/sendMail': () => { throw new Error('timeout'); } }).fn, 't', plain), (e) => e.message === 'send-unknown');
  await assert.rejects(GRAPH.sendDraft(fake({ 'POST /me/sendMail': res(503) }).fn, 't', plain), (e) => e.message === 'send-unknown');
  await assert.rejects(GRAPH.sendDraft(fake({ 'POST /me/sendMail': res(400) }).fn, 't', plain), (e) => e.message === 'graph' && !e.unknown);
});

const sending = (extra = {}) => ({ drafts: [{ id: 'd-0123456789', status: 'sending', ...extra }] });

test('store: an unknown failed draft cannot go back to pending without confirmation', () => {
  const failed = MST.setStatus(sending(), 'd-0123456789', 'failed', { error: 'send-unknown', unknown: true }).outbox;
  assert.deepEqual(MST.setStatus(failed, 'd-0123456789', 'pending', { error: undefined }), { error: 'unknown-confirm' });
  const ok = MST.setStatus(failed, 'd-0123456789', 'pending', { error: undefined }, { confirmUnknown: true });
  assert.equal(ok.draft.status, 'pending');
  assert.equal(ok.draft.unknown, undefined);
  // an ordinary failure retries freely
  const plain = MST.setStatus(sending(), 'd-0123456789', 'failed', { error: 'network' }).outbox;
  assert.equal(MST.setStatus(plain, 'd-0123456789', 'pending').draft.status, 'pending');
  // discarding an unknown draft stays possible
  assert.equal(MST.setStatus(failed, 'd-0123456789', 'discarded').draft.status, 'discarded');
});

test('store: normalizeOutbox flags an interrupted send as unknown', () => {
  const d = MST.normalizeOutbox(sending()).drafts[0];
  assert.equal(d.status, 'failed');
  assert.equal(d.error, 'interrupted');
  assert.equal(d.unknown, true);
});

test('wiring: main.js flags the draft and the retry needs confirmation; tool text states the 3 MB Graph limit', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /f\.unknown \? \{ unknown: true \}/);
  assert.match(main, /confirmUnknown: confirmUnknown === true/);
  const mcp = fs.readFileSync(path.join(__dirname, '..', 'src', 'mail-mcp.js'), 'utf8');
  assert.match(mcp, /Microsoft 365 accounts: 3 MB/);
  for (const l of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', `${l}.json`), 'utf8'));
    assert.ok(j.mail.error['send-unknown'] && j.mail.retryUnknownConfirm, l);
  }
});
