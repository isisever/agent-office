'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../src/mail/attach.js');
const MIME = require('../src/mail/mime.js');
const MST = require('../src/mail/store.js');
const GRAPH = require('../src/mail/graph.js');

const mk = () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-att-')));
  for (const d of ['.ssh', '.claude-x', 'Library/Keychains', 'Library/Application Support/Agent Office', 'docs']) fs.mkdirSync(path.join(home, d), { recursive: true });
  return home;
};
const put = (home, rel, size = 10) => { const p = path.join(home, rel); fs.writeFileSync(p, Buffer.alloc(size, 65)); return p; };

test('accepts regular files and reports name and size', () => {
  const home = mk();
  const r = A.validateAttachments([put(home, 'docs/report.pdf', 100)], { home });
  assert.deepStrictEqual(r.attachments.map((a) => [a.name, a.size]), [['report.pdf', 100]]);
});
test('rejects relative, missing, directory, and blocked paths', () => {
  const home = mk();
  assert.strictEqual(A.validateAttachments(['docs/x.pdf'], { home }).error, 'attachment-path');
  assert.strictEqual(A.validateAttachments([path.join(home, 'nope.pdf')], { home }).error, 'attachment-missing');
  assert.strictEqual(A.validateAttachments([path.join(home, 'docs')], { home }).error, 'attachment-not-file');
  for (const rel of ['.ssh/id', '.claude-x/s.json', 'Library/Keychains/k', 'Library/Application Support/Agent Office/state.json']) {
    assert.strictEqual(A.validateAttachments([put(home, rel)], { home }).error, 'attachment-blocked', rel);
  }
});
test('a symlink into a blocked folder is resolved and rejected', () => {
  const home = mk();
  const target = put(home, '.ssh/key');
  const link = path.join(home, 'docs/innocent.txt');
  fs.symlinkSync(target, link);
  assert.strictEqual(A.validateAttachments([link], { home }).error, 'attachment-blocked');
});
test('size limits: 20 MB each, 25 MB total', () => {
  const home = mk();
  assert.strictEqual(A.validateAttachments([put(home, 'docs/big', A.FILE_MAX + 1)], { home }).error, 'attachment-too-large');
  const a = put(home, 'docs/a', 15 * 1024 * 1024);
  const b = put(home, 'docs/b', 15 * 1024 * 1024);
  assert.strictEqual(A.validateAttachments([a, b], { home }).error, 'attachment-total');
});
test('store keeps only paths; bytes are read at send time', () => {
  const home = mk();
  const p = put(home, 'docs/r.txt', 5);
  const v = A.validateAttachments([p], { home });
  const r = MST.addDraft({ drafts: [] }, { account: { id: 'm-1', address: 'me@example.com' }, form: { to: ['you@example.com'], subject: 's', body: 'b' }, staff: { id: 's:1', name: 'x' }, project: { id: 'p', name: 'p' }, attachments: v.attachments });
  assert.deepStrictEqual(Object.keys(r.draft.attachments[0]).sort(), ['name', 'path', 'size']);
  fs.writeFileSync(p, 'HELLO');
  const f = A.readAttachments(r.draft.attachments, { home });
  assert.strictEqual(f.files[0].data.toString(), 'HELLO');
});
test('MIME multipart: text part plus RFC 2231 attachment, base64 round-trips', () => {
  const data = Buffer.from('%PDF-1.4 test');
  const m = MIME.buildMessage({ from: 'me@example.com', to: ['you@example.com'], subject: 'Hi', body: 'See file', attachments: [{ name: 'Rapor ş.pdf', data }] });
  assert.match(m.raw, /Content-Type: multipart\/mixed; boundary="(=_ao_[0-9a-f]+)"/);
  assert.match(m.raw, /Content-Type: application\/pdf; name="Rapor _\.pdf"/);
  assert.match(m.raw, /filename\*=UTF-8''Rapor%20%C5%9F\.pdf/);
  const b64 = m.raw.split('Content-Transfer-Encoding: base64\r\n\r\n')[2].split('\r\n--')[0].replace(/\r\n/g, '');
  assert.strictEqual(Buffer.from(b64, 'base64').toString(), '%PDF-1.4 test');
  assert.ok(m.raw.trimEnd().endsWith('--'));
});
test('no attachments keeps the single-part message', () => {
  const m = MIME.buildMessage({ from: 'me@example.com', to: ['you@example.com'], subject: 'Hi', body: 'x' });
  assert.match(m.raw, /Content-Type: text\/plain/);
});
test('Graph sendMail carries fileAttachment (mocked fetch, nothing is sent)', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, body: init?.body }); return { ok: true, status: 202, text: async () => '', json: async () => ({}) }; };
  await GRAPH.sendDraft(fetchFn, 'tok', { to: ['a@example.com'], cc: [], subject: 's', body: 'b', attachments: [{ name: 'a.pdf', data: Buffer.from('x') }] });
  const sent = JSON.parse(calls.find((c) => /sendMail/.test(c.url)).body);
  assert.strictEqual(sent.message.attachments[0]['@odata.type'], '#microsoft.graph.fileAttachment');
  assert.strictEqual(sent.message.attachments[0].contentBytes, Buffer.from('x').toString('base64'));
});
