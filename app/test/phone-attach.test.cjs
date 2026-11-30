const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../src/phone-attach.js');
const W = require('../src/link-wire.js');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const mk = (opts = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-'));
  const clock = { t: 1000 };
  const store = A.createUploadStore({ dir: path.join(dir, 'up'), now: () => clock.t, ...opts });
  return { dir, clock, store };
};
const id = (n) => 'u' + n;
function upload(store, owner, uid, buf, name = 'a.txt', step = 1000) {
  assert.equal(store.begin(owner, { id: uid, name, size: buf.length, sha256: sha(buf) }), 'ok');
  let seq = 0;
  for (let o = 0; o < buf.length; o += step) {
    assert.equal(store.chunk(owner, { id: uid, seq: seq++, data: buf.subarray(o, o + step).toString('base64') }), 'ok');
  }
  return store.end(owner, { id: uid });
}

test('chunks reassemble into a 0600 file and take() returns its path until it is settled', () => {
  const { store } = mk();
  const buf = crypto.randomBytes(5000);
  assert.equal(upload(store, 'dev', id(1), buf, 'pic.jpg'), 'ok');
  const paths = store.take('dev', [id(1)]);
  assert.equal(paths.length, 1);
  assert.deepEqual(fs.readFileSync(paths[0]), buf);
  assert.equal(fs.statSync(paths[0]).mode & 0o777, 0o600);
  store.settle('dev', [id(1)], true);
  assert.equal(store.take('dev', [id(1)]), null);
});

test('another device cannot take an upload', () => {
  const { store } = mk();
  upload(store, 'dev', id(1), Buffer.from('hello'));
  assert.equal(store.take('other', [id(1)]), null);
});

test('sha256 mismatch is refused and nothing is kept', () => {
  const { store } = mk();
  const buf = Buffer.from('hello world');
  store.begin('dev', { id: id(1), name: 'a.txt', size: buf.length, sha256: sha(Buffer.from('other')) });
  store.chunk('dev', { id: id(1), seq: 0, data: buf.toString('base64') });
  assert.equal(store.end('dev', { id: id(1) }), 'bad-attachment');
  assert.equal(store.take('dev', [id(1)]), null);
});

test('size mismatch (short upload) is refused', () => {
  const { store } = mk();
  const buf = Buffer.from('hello world');
  store.begin('dev', { id: id(1), name: 'a.txt', size: buf.length, sha256: sha(buf) });
  store.chunk('dev', { id: id(1), seq: 0, data: buf.subarray(0, 4).toString('base64') });
  assert.equal(store.end('dev', { id: id(1) }), 'bad-attachment');
});

test('size cap: a declared size over 10 MB is refused', () => {
  const { store } = mk();
  assert.equal(store.begin('dev', { id: id(1), name: 'big.bin', size: A.ATTACH_MAX_BYTES + 1, sha256: 'a'.repeat(64) }), 'too-large');
  assert.equal(store.begin('dev', { id: id(2), name: 'empty', size: 0, sha256: 'a'.repeat(64) }), 'bad-attachment');
});

test('size cap: more data than declared aborts the upload', () => {
  const { store } = mk();
  store.begin('dev', { id: id(1), name: 'a.txt', size: 4, sha256: 'a'.repeat(64) });
  assert.notEqual(store.chunk('dev', { id: id(1), seq: 0, data: Buffer.from('too long').toString('base64') }), 'ok');
  assert.equal(store.end('dev', { id: id(1) }), 'stale');
});

test('a chunk out of order is refused', () => {
  const { store } = mk();
  store.begin('dev', { id: id(1), name: 'a.txt', size: 10, sha256: 'a'.repeat(64) });
  assert.notEqual(store.chunk('dev', { id: id(1), seq: 1, data: Buffer.from('abc').toString('base64') }), 'ok');
});

test('an incomplete upload times out after 2 minutes', () => {
  const { store, clock } = mk();
  const buf = Buffer.from('hello world');
  store.begin('dev', { id: id(1), name: 'a.txt', size: buf.length, sha256: sha(buf) });
  store.chunk('dev', { id: id(1), seq: 0, data: buf.subarray(0, 5).toString('base64') });
  clock.t += A.ATTACH_TIMEOUT_MS + 1;
  store.sweep();
  assert.equal(store.size(), 0);
  assert.equal(store.chunk('dev', { id: id(1), seq: 1, data: buf.subarray(5).toString('base64') }), 'stale');
  assert.equal(store.end('dev', { id: id(1) }), 'stale');
});

test('at most 3 files per message', () => {
  const { store } = mk();
  for (let n = 1; n <= 3; n++) assert.equal(upload(store, 'dev', id(n), Buffer.from('x' + n)), 'ok');
  assert.equal(store.begin('dev', { id: id(4), name: 'd.txt', size: 1, sha256: 'a'.repeat(64) }), 'open-cap');
  assert.equal(store.take('dev', [id(1), id(2), id(3), id(4)]), null);
  assert.equal(store.take('dev', [id(1), id(1)]), null);
  assert.equal(store.take('dev', [id(1), id(2)]).length, 2);
});

test('file names cannot escape the directory', () => {
  const { store, dir } = mk();
  upload(store, 'dev', id(1), Buffer.from('x'), '../../evil.sh');
  const p = store.take('dev', [id(1)])[0];
  assert.equal(path.dirname(p), path.join(dir, 'up'));
  assert.equal(A.safeName('../../evil.sh').includes('/'), false);
});

test('wire: attach frames and ctl-send attachments are validated', () => {
  assert.ok(W.CTL_CAPS.includes('attach'));
  const begin = { t: 'ctl-attach-begin', id: 'abc', name: 'a.png', size: 5, sha256: 'a'.repeat(64) };
  assert.ok(W.validateCtl(begin));
  assert.ok(!W.validateCtl({ ...begin, sha256: 'zz' }));
  assert.ok(!W.validateCtl({ ...begin, size: 1.5 }));
  assert.ok(W.validateCtl({ t: 'ctl-attach-chunk', id: 'abc', seq: 0, data: 'AAAA' }));
  assert.ok(!W.validateCtl({ t: 'ctl-attach-chunk', id: 'abc', seq: 0, data: 'A'.repeat(48 * 1024 + 1) }));
  assert.ok(W.validateCtl({ t: 'ctl-attach-end', id: 'abc' }));
  const send = { t: 'ctl-send', id: 'm1', project: 'p', text: 'hi', attachments: ['abc'] };
  assert.ok(W.validateCtl(send));
  assert.ok(!W.validateCtl({ ...send, attachments: ['a', 'b', 'c', 'd'] }));
  assert.ok(!W.validateCtl({ ...send, attachments: [] }));
});

test('cancel forgets an open or finished upload and frees its slot', () => {
  const { store } = mk();
  upload(store, 'dev', id(1), Buffer.from('a'));
  store.begin('dev', { id: id(2), name: 'b.txt', size: 3, sha256: 'a'.repeat(64) });
  store.cancel('dev', id(1)); store.cancel('dev', id(2));
  assert.equal(store.size(), 0);
  assert.equal(store.take('dev', [id(1)]), null);
});

test('drop forgets everything of one phone and nothing of another', () => {
  const { store } = mk();
  upload(store, 'dev', id(1), Buffer.from('a'));
  upload(store, 'other', id(2), Buffer.from('b'));
  store.drop('dev');
  assert.equal(store.take('dev', [id(1)]), null);
  assert.equal(store.take('other', [id(2)]).length, 1);
});

test('cap counts only the message being written: claimed files do not count', () => {
  const { store } = mk();
  for (let n = 1; n <= 3; n++) upload(store, 'dev', id(n), Buffer.from('x' + n));
  assert.equal(store.begin('dev', { id: id(4), name: 'd.txt', size: 1, sha256: 'a'.repeat(64) }), 'open-cap');
  assert.equal(store.take('dev', [id(1), id(2), id(3)]).length, 3);   // a message names them (queued)
  assert.equal(store.begin('dev', { id: id(4), name: 'd.txt', size: 1, sha256: 'a'.repeat(64) }), 'ok');
});

test('a claimed upload survives until the message is delivered; a refused message releases it', () => {
  const { store } = mk();
  upload(store, 'dev', id(1), Buffer.from('a'));
  const p = store.take('dev', [id(1)]);
  store.cancel('dev', id(1));                       // a late chip removal cannot pull the file from a queued message
  assert.equal(store.take('dev', [id(1)]).length, 1);
  store.settle('dev', [id(1)], false);              // refused: usable again
  assert.equal(store.take('dev', [id(1)])[0], p[0]);
  store.settle('dev', [id(1)], true);               // delivered: consumed
  assert.equal(store.take('dev', [id(1)]), null);
  assert.ok(fs.existsSync(p[0]));                   // the file itself stays for the 7-day cleanup
});

test('a name over 255 characters is answered with bad-attachment; the wire still carries it to the store', () => {
  const { store } = mk();
  const name = 'n'.repeat(300) + '.png';
  assert.ok(W.validateCtl({ t: 'ctl-attach-begin', id: 'abc', name, size: 5, sha256: 'a'.repeat(64) }));
  assert.equal(store.begin('dev', { id: id(1), name, size: 5, sha256: 'a'.repeat(64) }), 'bad-attachment');
  assert.ok(W.validateCtl({ t: 'ctl-attach-cancel', id: 'abc' }));
});
