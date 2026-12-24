'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const VC = require('../src/voice-core.js');
const C = require('../src/meetings/stt-core.js');
const { createStt, afconvertArgs, AFCONVERT } = require('../src/meetings/stt.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aom-t-'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function serve(payload, { failFirst = false } = {}) {
  const seen = [];
  let first = failFirst;
  const srv = http.createServer((req, res) => {
    const range = req.headers.range; seen.push(range || null);
    const start = range ? Number(/bytes=(\d+)-/.exec(range)[1]) : 0;
    if (first) { first = false; res.writeHead(200, { 'Content-Length': payload.length }); res.write(payload.subarray(0, 40)); setTimeout(() => res.destroy(), 20); return; }
    res.writeHead(range ? 206 : 200, { 'Content-Length': payload.length - start });
    res.end(payload.subarray(start));
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/m.bin` })));
}
function make(payload, extra = {}) {
  const ud = tmp();
  const entry = { file: 'fake.bin', size: payload.length, sha256: sha(payload), repo: 'x/y', revision: 'r', dir: 'meetings' };
  return { ud, entry, stt: (urlFor, deps = {}) => createStt({ userData: ud, binary: '/nope', deps: { models: { fake: entry }, vad: { ...entry, file: 'vad.bin' }, urlFor, ...deps, ...extra } }) };
}

test('download resumes a .part file with a Range request and verifies sha256', async () => {
  const payload = crypto.randomBytes(5000);
  const { srv, seen, url } = await serve(payload);
  const m = make(payload);
  try {
    fs.mkdirSync(path.join(m.ud, 'meetings-models'), { recursive: true });
    fs.writeFileSync(path.join(m.ud, 'meetings-models', 'fake.bin.part'), payload.subarray(0, 2000));
    const stt = m.stt(() => url);
    await stt.download('fake');
    assert.deepEqual(seen, ['bytes=2000-']);
    assert.ok(fs.readFileSync(path.join(m.ud, 'meetings-models', 'fake.bin')).equals(payload));
    assert.equal(stt.modelStatus().models.fake.present, true);
    assert.deepEqual(stt.remove('fake'), { ok: true });
    assert.equal(stt.modelStatus().models.fake.present, false);
  } finally { srv.close(); }
});

test('download: checksum failure deletes the part and the file', async () => {
  const payload = crypto.randomBytes(3000);
  const { srv, url } = await serve(Buffer.concat([payload.subarray(0, 2999), Buffer.from([payload[2999] ^ 1])]));
  const m = make(payload);
  try {
    await assert.rejects(m.stt(() => url).download('fake'), /checksum/);
    const d = path.join(m.ud, 'meetings-models');
    assert.deepEqual(fs.readdirSync(d), []);
  } finally { srv.close(); }
});

test('remove refuses the shared voice model; unknown ids rejected', async () => {
  const m = make(Buffer.alloc(10));
  const stt = createStt({ userData: m.ud, binary: '/nope' });
  assert.deepEqual(stt.remove(C.FAST_MODEL), { ok: false, reason: 'shared' });
  assert.deepEqual(stt.remove('nope'), { ok: false, reason: 'unknown' });
  await assert.rejects(stt.download('nope'), /model/);
});

test('afconvert: absolute binary, argv list, no shell; phone.wav is the joined PCM', async () => {
  const ud = tmp(); const dir = path.join(ud, 'm'); fs.mkdirSync(path.join(dir, 'phone'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'phone', 'chunk-0002.m4a'), 'b'); fs.writeFileSync(path.join(dir, 'phone', 'chunk-0001.m4a'), 'a');
  const calls = [];
  const execFile = async (file, args) => {
    calls.push([file, args]);
    const pcm = Buffer.alloc(3200, args[args.length - 2].endsWith('0001.m4a') ? 1 : 2);
    fs.writeFileSync(args[args.length - 1], Buffer.concat([VC.wavHeader(pcm.length), pcm]));
  };
  const stt = createStt({ userData: ud, binary: '/nope', deps: { execFile } });
  const out = await stt.convertPhone(dir);
  assert.equal(AFCONVERT, '/usr/bin/afconvert');
  assert.deepEqual(afconvertArgs('/a.m4a', '/b.wav'), ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', '/a.m4a', '/b.wav']);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([f, a]) => f === AFCONVERT && Array.isArray(a) && a.slice(0, 6).join(' ') === '-f WAVE -d LEI16@16000 -c 1'));
  assert.ok(calls[0][1][6].endsWith('chunk-0001.m4a'));
  const wav = fs.readFileSync(out);
  assert.equal(C.parseWav(wav).dataBytes, 6400);
  assert.equal(wav[44], 1); assert.equal(wav[44 + 3200], 2);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'meetings', 'stt.js'), 'utf8');
  assert.ok(!/shell:\s*true/.test(src) && !/\bexec\(/.test(src));
});

test('transcribe: one job at a time, request timeout is >= 15 min, prompt + language sent per request', async () => {
  const ud = tmp(); const dir = path.join(ud, 'm'); fs.mkdirSync(dir, { recursive: true });
  const pcm = Buffer.alloc(32000 * 3);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 ? 9000 : -9000, i);
  fs.writeFileSync(path.join(dir, 'mic.wav'), Buffer.concat([VC.wavHeader(pcm.length), pcm]));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ channels: ['mic'] }));
  const mdir = path.join(ud, 'meetings-models'); fs.mkdirSync(mdir, { recursive: true });
  fs.writeFileSync(path.join(mdir, 'ggml-large-v3.bin'), 'x'); fs.writeFileSync(path.join(mdir, 'ggml-silero-v5.1.2.bin'), 'x');
  const models = { 'large-v3': { ...C.MODELS['large-v3'], size: 1 } };
  const vad = { ...C.VAD_MODEL, size: 1 };
  const posts = []; let running = 0; let maxRunning = 0; let timeoutMs = 0;
  const fakeProc = { exitCode: null, signalCode: null, killed: false, kill() { this.killed = true; }, on() {}, stdout: null, stderr: null };
  const request = async (ep, o) => {
    if (o.method === 'GET') return { status: 200, body: Buffer.from('<title>Whisper.cpp Server</title>') };
    running++; maxRunning = Math.max(maxRunning, running); timeoutMs = o.timeoutMs;
    posts.push(o.body.toString('latin1'));
    await new Promise((r) => setTimeout(r, 30)); running--;
    return { status: 200, body: Buffer.from(JSON.stringify({ language: 'turkish', segments: [{ start: 0.5, end: 1.5, text: 'Merhaba' }] })) };
  };
  const stt = createStt({ userData: ud, binary: '/bin/echo', deps: { models, vad, spawn: () => fakeProc, probeBinary: async () => 'ok', request, modelOk: async () => true, idleMs: 60000, startMs: 5000 } });
  const [a, b] = await Promise.all([stt.transcribe(dir, { lang: 'tr', prompt: 'Nodesy\nproje' }), stt.transcribe(dir, { lang: 'tr' })]);
  assert.equal(maxRunning, 1);
  assert.ok(timeoutMs >= 15 * 60 * 1000);
  assert.equal(a.transcript.segments[0].text, 'Merhaba');
  assert.equal(a.transcript.segments[0].ch, 'mic');
  assert.ok(posts[0].includes('name="language"\r\n\r\ntr') && posts[0].includes('name="prompt"\r\n\r\nNodesy proje'));
  assert.ok(!posts[1].includes('name="prompt"'));
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'transcript.json'), 'utf8')).v === 1);
  assert.ok(b.ok);
  stt.stop();
});

test('transcribe without the model reports model-missing', async () => {
  const ud = tmp(); const dir = path.join(ud, 'm'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'mic.wav'), Buffer.concat([VC.wavHeader(64000), Buffer.alloc(64000)]));
  const stt = createStt({ userData: ud, binary: '/bin/echo', deps: { probeBinary: async () => 'ok' } });
  await assert.rejects(stt.transcribe(dir, { lang: 'tr' }), /model-missing/);
});

test('convertPhone reads only the declared chunks', async () => {
  const ud = tmp(); const dir = path.join(ud, 'm'); fs.mkdirSync(path.join(dir, 'phone'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ chunks: 1 }));
  fs.writeFileSync(path.join(dir, 'phone', 'chunk-0001.m4a'), 'a'); fs.writeFileSync(path.join(dir, 'phone', 'chunk-0002.m4a'), 'b');
  let n = 0;
  const execFile = async (file, args) => { n++; const pcm = Buffer.alloc(3200, 1); fs.writeFileSync(args[args.length - 1], Buffer.concat([VC.wavHeader(pcm.length), pcm])); };
  await createStt({ userData: ud, binary: '/nope', deps: { execFile } }).convertPhone(dir);
  assert.equal(n, 1);
});

test('auto language: a failed window and unsure guesses do not vote; windows are spread over the recording', async () => {
  const ud = tmp(); const dir = path.join(ud, 'm'); fs.mkdirSync(dir);
  const pcm = Buffer.alloc(32000 * 90);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 ? 9000 : -9000, i);
  fs.writeFileSync(path.join(dir, 'mic.wav'), Buffer.concat([VC.wavHeader(pcm.length), pcm]));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ channels: ['mic'] }));
  const mdir = path.join(ud, 'meetings-models'); fs.mkdirSync(mdir, { recursive: true });
  fs.writeFileSync(path.join(mdir, 'ggml-large-v3.bin'), 'x'); fs.writeFileSync(path.join(mdir, 'ggml-silero-v5.1.2.bin'), 'x');
  const models = { 'large-v3': { ...C.MODELS['large-v3'], size: 1 } };
  const vad = { ...C.VAD_MODEL, size: 1 };
  const proc = { exitCode: null, signalCode: null, killed: false, kill() { this.killed = true; }, on() {}, stdout: null, stderr: null };
  // window 1 is an unsure English guess, window 2 fails, window 3 is a sure Turkish one
  const replies = [{ language: 'english', detected_language_probability: 0.34 }, null, { language: 'turkish', detected_language_probability: 0.99 }];
  const sizes = []; let n = 0;
  const request = async (ep, o) => {
    if (o.method === 'GET') return { status: 200, body: Buffer.from('<title>Whisper.cpp Server</title>') };
    const i = n++; sizes.push(o.body.length);
    if (i === 1) return { status: 500, body: Buffer.alloc(0) };
    return { status: 200, body: Buffer.from(JSON.stringify({ ...(replies[i] || {}), segments: [] })) };
  };
  const stt = createStt({ userData: ud, binary: '/bin/echo', deps: { models, vad, spawn: () => proc, probeBinary: async () => 'ok', request, modelOk: async () => true, idleMs: 60000, startMs: 5000 } });
  const r = await stt.transcribe(dir, { lang: 'auto', uiLang: 'en' });
  stt.stop();
  assert.equal(r.transcript.lang, 'tr');
  assert.equal(n, 4);
  assert.ok(sizes.slice(0, 3).every((s) => s > 32000 * 29 && s < 32000 * 31));
});
