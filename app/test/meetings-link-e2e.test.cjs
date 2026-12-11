'use strict';
// Meetings over the phone link: a CtlClient pairs with a desktop Link on a local DHT testnet, uploads three chunks
// (with a forced disconnect in chunk 2), lists, and reads a paged transcript.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const W = require('../src/link-wire.js');
const { createUploads } = require('../src/meetings/uploads.js');

test('phone uploads 3 chunks with a disconnect, lists and pages a transcript', { timeout: 120000 }, async (t) => {
  let Hyperswarm; let createTestnet; let CtlClient;
  try { Hyperswarm = require('hyperswarm'); createTestnet = require('hyperdht/testnet'); ({ CtlClient } = require('../../ios/core/ctl-client.js')); } catch { t.skip('hyperswarm or ios/core not available'); return; }
  const { Link } = require('../src/link.js');
  const testnet = await createTestnet(3);
  t.after(() => testnet.destroy());
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const metas = new Map();
  const store = {
    create: (m) => { fs.mkdirSync(path.join(root, m.id), { recursive: true }); metas.set(m.id, { ...m }); return m; },
    get: (id) => metas.get(id) || null,
    update: (id, p) => Object.assign(metas.get(id), p),
    remove: (id) => metas.delete(id),
    dirOf: (id) => path.join(root, id),
    list: () => [...metas.values()],
  };
  const uploads = createUploads({ store });
  const MID = 'm-20261211-101500-ab12';
  const text = 'Toplantıda şunları konuştuk: öğrenci çalışması ğüşiöç. '.repeat(40);
  const segments = Array.from({ length: 300 }, (_, i) => ({ id: i, ch: 'mic', start: i, end: i + 1, text }));
  metas.set(MID, { id: MID, title: 'Old', state: 'ready', createdAt: 1, source: 'mac' });
  let push;
  const dep = { list: () => [...metas.values()], readPart: (mid, part) => (mid === MID && part === 'transcript' ? { segments } : null), uploads, onChanged: (cb) => { push = cb; return () => {}; } };
  const kp = () => require('hyperdht').keyPair();
  const desk = new Link({ keyPair: kp(), name: 'Desk', bootstrap: testnet.bootstrap, confirmPair: () => true, log: () => {}, platform: 'darwin', meetings: dep });
  t.after(() => desk.destroy());
  const { code } = await desk.invite({ kind: 'controller' });
  const url = W.pairUrl({ code, name: desk.view().name, pub: desk.view().pairing.pub });
  const events = [];
  const phone = new CtlClient({ Hyperswarm, crypto, keyPair: kp(), name: 'iPhone', bootstrap: testnet.bootstrap, onEvent: (e) => events.push(e) });
  t.after(() => phone.destroy());
  await phone.pair(url);
  const until = async (f, n = 300) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f(), 'timed out'); };
  await until(() => phone.view);
  assert.ok(phone.peerCaps.includes('meetings'));
  const hello = () => phone.write({ t: 'hello', v: 2, name: 'iPhone', caps: [...W.CTL_CAPS, 'meetings'] });
  hello();
  await until(() => desk.meetingsCap(desk.devices.find((d) => d.kind === 'controller').pub));
  const wait = (pred) => until(() => events.some(pred)).then(() => events.find(pred));

  phone.write({ t: 'meet-list', id: 'l1' });
  const list = await wait((e) => e.t === 'meet-list' && e.id === 'l1');
  assert.equal(list.items[0].id, MID);

  // upload: 3 fake chunks, forced disconnect in the middle of chunk 2
  const PID = 'p-12345678-1234-1234-1234-123456789abc';
  const chunks = [1, 2, 3].map(() => crypto.randomBytes(70 * 1024));
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const begin = async (n) => { const id = `b${n}-${events.length}`; phone.write({ t: 'meet-up-begin', id, mid: PID, title: 'Phone', createdAt: 5, chunk: n, size: chunks[n - 1].length, sha256: sha(chunks[n - 1]), ext: 'm4a' }); return wait((e) => e.t === 'meet-up-ack' && e.id === id); };
  const send = (n, from, to) => { for (let off = from; off < to; off += 32 * 1024) phone.write({ t: 'meet-up-data', mid: PID, chunk: n, off, data: chunks[n - 1].subarray(off, Math.min(to, off + 32 * 1024)).toString('base64') }); };
  const finish = async (n) => { const id = `e${n}`; phone.write({ t: 'meet-up-end', id, mid: PID, chunk: n }); const a = await wait((e) => e.t === 'meet-up-ack' && e.id === id); assert.equal(a.ok, true); };
  assert.equal((await begin(1)).have, 0);
  send(1, 0, chunks[0].length); await finish(1);
  assert.equal((await begin(2)).have, 0);
  send(2, 0, 64 * 1024);
  await until(() => fs.existsSync(path.join(root, PID, 'phone', 'chunk-0002.m4a.part')) && fs.statSync(path.join(root, PID, 'phone', 'chunk-0002.m4a.part')).size === 64 * 1024);
  phone.conn.destroy();   // forced disconnect
  await new Promise((r) => setTimeout(r, 200));
  phone.startRecovery({ immediate: true });
  await until(() => phone.conn && !phone.conn.destroyed && phone.peerCaps, 400);
  hello();
  await until(() => desk.meetingsCap(desk.devices.find((d) => d.kind === 'controller').pub));
  const again = await begin(2);
  assert.equal(again.have, 64 * 1024);   // resumes from what the desktop stored
  send(2, again.have, chunks[1].length); await finish(2);
  assert.equal((await begin(3)).have, 0);
  send(3, 0, chunks[2].length); await finish(3);
  phone.write({ t: 'meet-up-done', id: 'd1', mid: PID, chunks: 3, durationMs: 3000 });
  assert.equal((await wait((e) => e.t === 'meet-up-ack' && e.id === 'd1')).ok, true);
  assert.equal(metas.get(PID).state, 'queued');
  assert.deepEqual(fs.readFileSync(path.join(root, PID, 'phone', 'chunk-0002.m4a')), chunks[1]);

  // push on change
  push({ id: PID, title: 'Phone', state: 'queued', source: 'phone' });
  assert.equal((await wait((e) => e.t === 'meet-changed')).row.id, PID);

  // paged transcript: every page encodes and the pages add up
  const got = []; let cursor; let pages = 0;
  for (;;) {
    const id = `g${pages++}`;
    phone.write({ t: 'meet-get', id, mid: MID, part: 'transcript', ...(cursor !== undefined ? { cursor } : {}) });
    const part = await wait((e) => e.t === 'meet-part' && e.id === id);
    got.push(...part.data.segments);
    if (part.last) break;
    cursor = part.next;
  }
  assert.ok(pages > 2);
  assert.deepEqual(got, segments);
});
