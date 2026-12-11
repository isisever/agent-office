// Meetings WAV writer: node --test app/test/meetings-wav.test.cjs
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wav = require('../src/meetings/wav.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ao-wav-'));

test('header: 16 kHz mono PCM16 with the data size', () => {
  const h = wav.header(32000);
  assert.equal(h.length, 44);
  assert.equal(h.toString('ascii', 0, 4), 'RIFF');
  assert.equal(h.readUInt32LE(4), 36 + 32000);
  assert.equal(h.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(h.readUInt16LE(20), 1);
  assert.equal(h.readUInt16LE(22), 1);
  assert.equal(h.readUInt32LE(24), 16000);
  assert.equal(h.readUInt32LE(28), 32000);
  assert.equal(h.readUInt16LE(34), 16);
  assert.equal(h.readUInt32LE(40), 32000);
});

test('append + finalize: sizes fixed up, mode 0600, odd byte dropped', () => {
  const f = path.join(tmp(), 'a.wav');
  const w = wav.createWriter(f);
  w.append(Buffer.alloc(3200, 1));
  w.append(Buffer.alloc(3201, 2));
  assert.equal(w.bytes, 6400);
  assert.equal(w.durationMs, 200);
  w.finalize();
  w.finalize();   // idempotent
  const b = fs.readFileSync(f);
  assert.equal(b.length, 44 + 6400);
  assert.equal(b.readUInt32LE(40), 6400);
  assert.equal(b.readUInt32LE(4), 36 + 6400);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.throws(() => w.append(Buffer.alloc(2)), /closed/);
});

test('appendSilence writes zeros of the right length', () => {
  const f = path.join(tmp(), 's.wav');
  const w = wav.createWriter(f);
  w.appendSilence(1500);
  w.finalize();
  const b = fs.readFileSync(f);
  assert.equal(b.length, 44 + 48000);
  assert.ok(b.subarray(44).every((x) => x === 0));
});

test('repair: a truncated, never-finalized file becomes valid', () => {
  const f = path.join(tmp(), 't.wav');
  const w = wav.createWriter(f);
  w.append(Buffer.alloc(32001, 7));   // 32000 kept
  // no finalize: header still says 0 bytes; also cut one sample byte
  fs.appendFileSync(f, Buffer.from([9]));
  const r = wav.repair(f);
  assert.deepEqual([r.ok, r.dataBytes, r.durationMs], [true, 32000, 1000]);
  const b = fs.readFileSync(f);
  assert.equal(b.length, 44 + 32000);
  assert.equal(b.readUInt32LE(40), 32000);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  w.finalize();
});

test('repair: missing file is not ok, header-only file is empty', () => {
  const d = tmp();
  assert.equal(wav.repair(path.join(d, 'none.wav')).ok, false);
  const f = path.join(d, 'e.wav');
  fs.writeFileSync(f, Buffer.alloc(10));
  const r = wav.repair(f);
  assert.deepEqual([r.ok, r.dataBytes], [true, 0]);
  assert.equal(fs.statSync(f).size, 44);
});

test('parsePcm16: walks chunks (extensible fmt + filler), converts Int16 to Float32', () => {
  const pcm = Buffer.alloc(8); [0, 16384, -32768, 32767].forEach((v, i) => pcm.writeInt16LE(v, i * 2));
  const fmt = Buffer.alloc(40); fmt.writeUInt16LE(0xfffe, 0); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(16000, 4); fmt.writeUInt16LE(16, 14); fmt.writeUInt16LE(22, 16); fmt.writeUInt16LE(1, 24);
  const chunk = (id, b) => { const h = Buffer.alloc(8); h.write(id, 0, 'ascii'); h.writeUInt32LE(b.length, 4); return Buffer.concat([h, b]); };
  const body = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('FLLR', Buffer.alloc(4)), chunk('data', pcm)]);
  const riff = Buffer.concat([Buffer.from('RIFF'), Buffer.from(new Uint32Array([body.length]).buffer), body]);
  const r = wav.parsePcm16(riff);
  assert.equal(r.sampleRate, 16000);
  assert.ok(r.samples instanceof Float32Array);
  assert.deepEqual(Array.from(r.samples), [0, 0.5, -1, 32767 / 32768]);
});

test('parsePcm16: canonical writer output round-trips; garbage is rejected', () => {
  const pcm = Buffer.alloc(4); pcm.writeInt16LE(-16384, 0); pcm.writeInt16LE(8192, 2);
  const r = wav.parsePcm16(Buffer.concat([wav.header(4), pcm]));
  assert.deepEqual(Array.from(r.samples), [-0.5, 0.25]);
  assert.throws(() => wav.parsePcm16(Buffer.from('nope nope nope nope')));
});
