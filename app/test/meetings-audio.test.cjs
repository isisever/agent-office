// Meetings audio compression (afconvert mocked) + the ao-meet playback fallback.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AU = require('../src/meetings/audio.js');
const PL = require('../src/meetings/pipeline.js');
const IPC = require('../src/meetings/ipc.js');
const { fakeStore } = require('./meetings-fakes.cjs');

const ID = 'm-20261211-100000-ab12';
const DUR = 'estimated duration: 12.5 sec\n';

/** Fake afconvert/afinfo: encode writes a small file, decode writes a 100-byte "wav". */
function fakeRun(opts = {}) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([path.basename(file), ...args]);
    if (file.endsWith('afinfo')) return opts.noDuration ? 'no info' : DUR;
    if (opts.fail) throw new Error('afconvert failed');
    const dst = args[args.length - 1];
    fs.writeFileSync(dst, Buffer.alloc(opts.empty ? 0 : args.includes('m4af') ? 10 : 100));
    return '';
  };
  return { run, calls };
}
/** A canonical 16 kHz mono 16-bit PCM WAV of `sec` seconds (silence). */
function wavOf(sec) {
  const n = Math.round(sec * 32000); const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36, 'latin1'); h.writeUInt32LE(n, 40);
  return Buffer.concat([h, Buffer.alloc(n)]);
}
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-aud-')); fs.writeFileSync(path.join(d, 'mic.wav'), wavOf(12.5)); fs.writeFileSync(path.join(d, 'system.wav'), wavOf(12.5)); return d; };

test('compressMeeting replaces each WAV with an m4a after verifying it', async () => {
  const d = mk(); const { run, calls } = fakeRun(); const lines = [];
  const r = await AU.compressMeeting(d, { run, log: (l) => lines.push(l) });
  assert.ok(r.mic.ok && r.system.ok);
  assert.ok(!fs.existsSync(path.join(d, 'mic.wav')) && fs.existsSync(path.join(d, 'mic.m4a')));
  assert.ok(!fs.existsSync(path.join(d, 'system.wav')) && fs.existsSync(path.join(d, 'system.m4a')));
  assert.ok(calls.some((c) => c[0] === 'afconvert' && c.includes('aac') && c.includes('32000')));
  assert.equal(lines.length, 2);
});

for (const [name, o] of [['failing afconvert', { fail: true }], ['empty output', { empty: true }], ['zero duration', { noDuration: true }]]) {
  test(`the WAV is kept on ${name}`, async () => {
    const d = mk(); const lines = [];
    const r = await AU.compressMeeting(d, { run: fakeRun(o).run, log: (l) => lines.push(l) });
    assert.ok(!r.mic.ok);
    assert.ok(fs.existsSync(path.join(d, 'mic.wav')) && !fs.existsSync(path.join(d, 'mic.m4a')));
    assert.deepEqual(fs.readdirSync(d).filter((f) => f.includes('.tmp')), []);
    assert.match(lines[0], /wav kept/);
  });
}

test('ensureWav returns the WAV when present, decodes the m4a otherwise, and cleans up', async () => {
  const d = mk();
  const a = await AU.ensureWav(d, 'mic', { run: fakeRun().run });
  assert.equal(a.file, path.join(d, 'mic.wav'));
  await AU.compressMeeting(d, { run: fakeRun().run });
  const { run, calls } = fakeRun();
  const b = await AU.ensureWav(d, 'mic', { run });
  assert.ok(fs.existsSync(b.file) && b.file.endsWith('mic.wav') && b.file !== path.join(d, 'mic.wav'));
  assert.deepEqual(calls[0].slice(1, 5), ['-f', 'WAVE', '-d', 'LEI16@16000']);
  b.cleanup();
  assert.ok(!fs.existsSync(b.file));
  assert.equal(await AU.ensureWav(d, 'phone', { run }), null);
});

test('migrateReady only touches ready meetings and is sequential', async () => {
  const store = fakeStore();
  const ID2 = 'm-20261211-110000-cd34';
  store.add({ id: ID, state: 'ready' }); store.add({ id: ID2, state: 'failed' });
  for (const id of [ID, ID2]) fs.writeFileSync(path.join(store.dirOf(id), 'mic.wav'), wavOf(12.5));
  const changed = await AU.migrateReady(store, { run: fakeRun().run });
  assert.deepEqual(changed, [ID]);
  assert.ok(fs.existsSync(path.join(store.dirOf(ID), 'mic.m4a')));
  assert.ok(fs.existsSync(path.join(store.dirOf(ID2), 'mic.wav')));
  assert.match(fs.readFileSync(path.join(store.dirOf(ID), 'pipeline.log'), 'utf8'), /audio mic/);
});

test('the pipeline compresses once the meeting is ready', async () => {
  const store = fakeStore();
  store.add({ id: ID, state: 'queued' });
  fs.writeFileSync(path.join(store.dirOf(ID), 'mic.wav'), wavOf(12.5));
  const reply = JSON.stringify({ type: 'result', subtype: 'success', structured_output: { title_suggestion: 'T', language: 'en', summary: 'S.', decisions: [], action_items: [], open_questions: [], topics: [] } });
  const p = PL.create({
    store, audioRun: fakeRun().run,
    stt: { async transcribe(dir) { fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify({ lang: 'en', segments: [{ start: 0, end: 1, speaker: 'mic', text: 'hello there everyone' }] })); } },
    runClaudeInput: async () => ({ stdout: reply }), account: () => ({}), jsonSchemaArgs: () => [], runDir: () => path.join(store.root, 'run'), settings: () => ({}), emit: () => {},
  });
  p.enqueue(ID); await p.idle();
  assert.equal(store.get(ID).state, 'ready');
  assert.ok(fs.existsSync(path.join(store.dirOf(ID), 'mic.m4a')) && !fs.existsSync(path.join(store.dirOf(ID), 'mic.wav')));
});

test('ao-meet serves the m4a with an audio/mp4 type when the WAV is gone', () => {
  const store = fakeStore(); store.add({ id: ID, state: 'ready' });
  const f = path.join(store.dirOf(ID), 'system.m4a'); fs.writeFileSync(f, Buffer.alloc(50));
  const r = IPC.resolveAudio(`ao-meet://${ID}/system`, 'bytes=10-19', store);
  assert.equal(r.status, 206); assert.equal(r.file, f); assert.equal(r.headers['Content-Type'], 'audio/mp4');
  assert.equal(IPC.resolveAudio(`ao-meet://${ID}/mic`, null, store).status, 404);
});

test('a m4a whose duration differs from the WAV by more than 1 s is rejected and the WAV is kept', async () => {
  const d = mk(); fs.writeFileSync(path.join(d, 'mic.wav'), wavOf(20)); // afinfo mock says 12.5 s
  const lines = [];
  const r = await AU.compressMeeting(d, { run: fakeRun().run, log: (l) => lines.push(l) });
  assert.ok(!r.mic.ok && /differs/.test(r.mic.reason));
  assert.ok(fs.existsSync(path.join(d, 'mic.wav')) && !fs.existsSync(path.join(d, 'mic.m4a')));
  assert.ok(r.system.ok); // 12.5 s vs 12.5 s passes
  fs.writeFileSync(path.join(d, 'x.wav'), wavOf(13)); // within 1 s
  assert.ok(Math.abs(AU.wavSeconds(path.join(d, 'x.wav')) - 13) < 0.01);
});

test('migrateReady re-reads each meeting and skips one that is no longer ready or that the pipeline is busy with', async () => {
  const store = fakeStore();
  const A = 'm-20261211-120000-aa11', B = 'm-20261211-130000-bb22', C = 'm-20261211-140000-cc33';
  for (const id of [A, B, C]) { store.add({ id, state: 'ready' }); fs.writeFileSync(path.join(store.dirOf(id), 'mic.wav'), wavOf(12.5)); }
  const realList = store.list.bind(store);
  store.list = () => { const rows = realList(); store.update(A, { state: 'queued' }); return rows; }; // stale snapshot: A changed after listing
  const changed = await AU.migrateReady(store, { run: fakeRun().run, isBusy: (id) => id === B });
  assert.deepEqual(changed, [C]);
  assert.ok(fs.existsSync(path.join(store.dirOf(A), 'mic.wav')) && fs.existsSync(path.join(store.dirOf(B), 'mic.wav')));
});

test('compression and migration never run on one meeting at once, and the pipeline reports isBusy', async () => {
  const d = mk(); let release; const gate = new Promise((r) => { release = r; });
  const slow = async (file, args) => { await gate; return fakeRun().run(file, args); };
  const first = AU.compressMeeting(d, { run: slow });
  const second = await AU.compressMeeting(d, { run: fakeRun().run });
  assert.ok(second.mic.skipped && second.mic.reason === 'locked');
  release(); await first;
  assert.ok(fs.existsSync(path.join(d, 'mic.m4a')));
  const store = fakeStore(); store.add({ id: ID, state: 'queued' });
  const pl = PL.create({ store, stt: { transcribe: () => new Promise(() => {}) }, deps: {} });
  assert.equal(pl.isBusy(ID), false);
  pl.enqueue(ID);
  assert.equal(pl.isBusy(ID), true);
});

test('sweepDecodeDirs removes only old aom-dec-* dirs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sweep-'));
  const old = path.join(tmp, 'aom-dec-old'), fresh = path.join(tmp, 'aom-dec-new'), other = path.join(tmp, 'keep-me');
  for (const p of [old, fresh, other]) fs.mkdirSync(p);
  const t = new Date(Date.now() - 2 * 3600000); fs.utimesSync(old, t, t); fs.utimesSync(other, t, t);
  assert.deepEqual(AU.sweepDecodeDirs({ tmpdir: tmp }), ['aom-dec-old']);
  assert.ok(!fs.existsSync(old) && fs.existsSync(fresh) && fs.existsSync(other));
});

test('canonicalizeWav rewrites an extensible-header WAV into a 44-byte header asynchronously', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-canon-')); const f = path.join(d, 'a.wav');
  const data = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const fmt = Buffer.alloc(40); fmt.writeUInt16LE(0xfffe, 0); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(16000, 4); fmt.writeUInt32LE(32000, 8); fmt.writeUInt16LE(2, 12); fmt.writeUInt16LE(16, 14);
  const chunk = (id, b) => { const h = Buffer.alloc(8); h.write(id, 0, 'latin1'); h.writeUInt32LE(b.length, 4); return Buffer.concat([h, b]); };
  const body = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), chunk('FLLR', Buffer.alloc(4)), chunk('data', data)]);
  const riff = Buffer.alloc(8); riff.write('RIFF', 0, 'latin1'); riff.writeUInt32LE(body.length, 4);
  fs.writeFileSync(f, Buffer.concat([riff, body]));
  const p = AU.canonicalizeWav(f); assert.ok(p instanceof Promise); await p;
  const out = fs.readFileSync(f);
  assert.equal(out.length, 52); assert.equal(out.readUInt16LE(20), 1); assert.deepEqual([...out.subarray(44)], [...data]);
});

test('ensureWav waits for a running compression and then decodes the m4a it left', async () => {
  const d = mk(); let release; const gate = new Promise((r) => { release = r; });
  const slow = async (file, args) => { await gate; return fakeRun().run(file, args); };
  const comp = AU.compressMeeting(d, { run: slow });
  assert.equal(AU.isCompressing(d), true);
  let got = null;
  const pending = AU.ensureWav(d, 'mic', { run: fakeRun().run }).then((r) => { got = r; return r; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got, null);
  release(); await comp;
  const w = await pending;
  assert.equal(AU.isCompressing(d), false);
  assert.ok(w && fs.existsSync(w.file));
  w.cleanup();
});
