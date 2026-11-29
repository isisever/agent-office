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
  assert.deepStrictEqual(Object.keys(r.draft.attachments[0]).sort(), ['dev', 'ino', 'name', 'path', 'size']);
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

test('denylist is case-insensitive and covers credential stores and secret names', () => {
  const home = mk();
  for (const d of ['.aws', '.config/gh', '.gnupg', '.kube', '.docker', 'Library/Cookies']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const blocked = [put(home, '.aws/credentials'), put(home, '.config/gh/hosts.yml'), put(home, '.gnupg/key'), put(home, '.kube/config'),
    put(home, '.docker/config.json'), put(home, 'Library/Cookies/c.binarycookies'), put(home, '.netrc'), put(home, '.git-credentials'), put(home, 'docs/.env.local')];
  for (const p of blocked) assert.strictEqual(A.validateAttachments([p], { home }).error, 'attachment-blocked', p);
  put(home, '.ssh/id_rsa');
  const caseCI = process.platform === 'darwin' || process.platform === 'win32';
  const upper = path.join(home, '.SSH', 'id_rsa');
  if (caseCI && fs.existsSync(upper)) assert.strictEqual(A.validateAttachments([upper], { home }).error, 'attachment-blocked');
  assert.strictEqual(A.validateAttachments([path.join(home, '.ssh', 'id_rsa')], { home }).error, 'attachment-blocked');
});
test('card model: hidden paths flagged, confirm text lists recipients and files', async () => {
  const M = await import('../src/mail-card-model.mjs');
  assert.ok(M.isHiddenPath('/home/me/.config/x.txt'));
  assert.ok(!M.isHiddenPath('/home/me/docs/x.txt'));
  const c = M.confirmDetail({ to: ['a@x.com'], cc: ['b@x.com'], attachments: [{ path: '/h/.aws/c', name: 'c' }] });
  assert.match(c, /a@x\.com/); assert.match(c, /b@x\.com/); assert.match(c, /\/h\/\.aws\/c \[hidden\]/);
});

test('graph: over 3 MB gives a clear error before any request', async () => {
  const calls = [];
  const f = async (url, o) => { calls.push(`${o.method} ${url}`); const ok = !/\/send$/.test(url); return { ok, status: ok ? 200 : 500, text: async () => '{"id":"D1"}', json: async () => ({ id: 'D1' }) }; };
  await assert.rejects(GRAPH.sendDraft(f, 't', { to: ['a@x.com'], cc: [], subject: 's', body: 'b', attachments: [{ name: 'big.bin', data: Buffer.alloc(4 * 1024 * 1024) }] }), /attachment-too-large/);
  assert.strictEqual(calls.length, 0);
});

test('finding 4: send refuses a swapped parent symlink and a swapped file (path and dev+ino)', () => {
  const home = mk();
  const p = put(home, 'docs/a.txt', 20);
  const v = A.validateAttachments([p], { home });
  const stored = MST.addDraft(MST.emptyOutbox(), { account: { id: 'a', address: 'a@example.com' }, form: { to: ['b@example.com'], subject: 's', body: 'b' }, staff: { id: 's', name: 'S' }, project: { id: 'p', name: 'P' }, attachments: v.attachments }).draft.attachments;
  assert.ok(stored[0].ino !== undefined && stored[0].dev !== undefined);
  const okRead = A.readAttachments(stored, { home }); assert.strictEqual(okRead.error, undefined); assert.strictEqual(okRead.files.length, 1);
  // parent folder replaced by a symlink to another folder holding a same-named file: the real path differs
  fs.mkdirSync(path.join(home, 'other'));
  put(home, 'other/a.txt', 20);
  fs.renameSync(path.join(home, 'docs'), path.join(home, 'docs-old'));
  fs.symlinkSync(path.join(home, 'other'), path.join(home, 'docs'));
  assert.strictEqual(A.readAttachments(stored, { home }).error, 'attachment-changed');
  // same path, different file (inode changed)
  fs.rmSync(path.join(home, 'docs')); fs.renameSync(path.join(home, 'docs-old'), path.join(home, 'docs'));
  // create the replacement first so the filesystem cannot reuse the freed inode
  put(home, 'docs/b.txt', 20); fs.renameSync(path.join(home, 'docs/b.txt'), p);
  const swapped = A.readAttachments(stored, { home });
  assert.strictEqual(swapped.error, 'attachment-changed');
});
test('finding 5: hard links, .envrc, shell history and extra credential folders are refused', () => {
  const home = mk();
  const real = put(home, 'docs/note.txt', 5);
  fs.linkSync(real, path.join(home, 'docs/alias.txt'));
  assert.strictEqual(A.validateAttachments([path.join(home, 'docs/alias.txt')], { home }).error, 'attachment-blocked');
  for (const rel of ['docs/.envrc', '.zsh_history', '.bash_history', '.azure/t', '.password-store/x', '.codex/auth.json', '.config/google-chrome/Cookies']) {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    assert.strictEqual(A.validateAttachments([put(home, rel)], { home }).error, 'attachment-blocked', rel);
  }
});
