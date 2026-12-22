'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const S = require('../src/handoff-stream.js');
const H = require('../src/handoff.js');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ao-streams-'));

/** A write stream that fails with ENOSPC on the first write (and optionally never drains). */
function failingStream() {
  const s = new EventEmitter();
  s.write = () => { setImmediate(() => s.emit('error', Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }))); return false; };
  s.end = () => {};
  s.destroy = () => {};
  return s;
}

test('FileOut rejects write() on a stream error instead of hanging', async () => {
  const dir = tmpDir();
  const dest = path.join(dir, 'partial');
  fs.writeFileSync(dest, 'x');
  const out = new S.FileOut(dest, { stream: failingStream() });
  await assert.rejects(out.write(Buffer.from('data')), /no space/);
  out.abort();
  assert.ok(!fs.existsSync(dest), 'partial file removed');
});

test('FileOut rejects end() on a stream error', async () => {
  const s = new EventEmitter();
  s.write = () => true;
  s.end = () => setImmediate(() => s.emit('error', new Error('disk full')));
  s.destroy = () => {};
  const out = new S.FileOut(path.join(tmpDir(), 'f'), { stream: s });
  await out.write(Buffer.from('a'));
  await assert.rejects(out.end(), /disk full/);
});

test('FileOut writes a real file', async () => {
  const f = path.join(tmpDir(), 'ok');
  const out = new S.FileOut(f);
  await out.write(Buffer.from('hello '));
  await out.write(Buffer.from('world'));
  await out.end();
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'hello world');
});

test('readRecords: a write error while streaming a body rejects and removes the partial file', async () => {
  const dir = tmpDir();
  const pack = path.join(dir, 'pack.gz');
  const src = path.join(dir, 'src.bin');
  fs.writeFileSync(src, Buffer.alloc(1000, 1));
  await S.writeRecords(pack, [{ header: { k: 'file', size: 1000 }, file: src }]);
  const dest = path.join(dir, 'missing-dir', 'out.bin'); // the directory does not exist: createWriteStream emits 'error'
  await assert.rejects(S.readRecords(pack, async (h, readBody) => { await readBody(dest); }));
  assert.ok(!fs.existsSync(dest));
});

async function receive(dir, lines, existing) {
  const root = path.join(dir, 'root');
  const target = path.join(root, 'projects', H.slugOf('/to'), 's1.jsonl');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (existing != null) fs.writeFileSync(target, existing);
  const src = path.join(dir, 'in.jsonl');
  fs.writeFileSync(src, lines);
  const pack = path.join(dir, 'pack.gz');
  await S.writeRecords(pack, [{ header: { k: 'file', area: 'projects', rel: 's1.jsonl', size: fs.statSync(src).size }, file: src }]);
  const res = await H.writeSessionFile(pack, { root, to: '/to', from: '/from', memoryDir: path.join(dir, 'mem'), factsFile: path.join(dir, 'facts.md') }, { inMemoryMax: 10 });
  return { res, target, text: () => fs.readFileSync(target, 'utf8') };
}

test('a streamed transcript appends only the missing tail when the existing file is a prefix', async () => {
  const dir = tmpDir();
  const a = '{"n":1,"cwd":"/from"}\n{"n":2}\n';
  const r = await receive(dir, `${a}{"n":3}\n{"n":4}\n`, a.replace('/from', '/to'));
  assert.strictEqual(r.text(), '{"n":1,"cwd":"/to"}\n{"n":2}\n{"n":3}\n{"n":4}\n');
  assert.strictEqual(r.res.written, 1);
  assert.ok(!fs.existsSync(`${r.target}.ao-incoming`) && !fs.existsSync(`${r.target}.ao-rewritten`));
});

test('a streamed transcript that is not a prefix gets only the lines the receiver lacks', async () => {
  const dir = tmpDir();
  const r = await receive(dir, '{"n":1}\n{"n":2}\n{"n":3}\n', '{"n":2}\n{"n":9}');
  assert.deepStrictEqual(r.text().split('\n').filter(Boolean), ['{"n":2}', '{"n":9}', '{"n":1}', '{"n":3}']);
});

test('a streamed transcript is created when the receiver has none', async () => {
  const r = await receive(tmpDir(), '{"n":1}\n{"n":2}\n', null);
  assert.strictEqual(r.text(), '{"n":1}\n{"n":2}\n');
});

test('readRecords: a read error on the pack file rejects instead of hanging', async () => {
  const dir = tmpDir();
  try {
    // a directory cannot be read as a file: the read stream errors (EISDIR) and the promise must settle
    await assert.rejects(Promise.race([S.readRecords(dir, async () => {}), new Promise((_, rej) => setTimeout(() => rej(new Error('hung')), 5000))]), (e) => e.message !== 'hung');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
