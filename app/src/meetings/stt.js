// Meetings transcription, main side. Downloads the meeting model and the VAD model (Range-resumable, size and sha256
// checked), runs its own whisper-server (spawned without a shell, own unix socket in a 0700 folder, stopped after
// IDLE_MS), converts phone chunks with afconvert (the only place that runs it) and turns each channel's WAV into
// transcript.json. One job at a time. Pure parts: ./stt-core.js. Mirrors src/voice.js.
'use strict';
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const VC = require('../voice-core.js');
const { renameRetry } = require('../sealed.js');
const { freePort, probeBinary, httpRequest } = require('../voice.js');
const C = require('./stt-core.js');
const AU = require('./audio.js');

const AFCONVERT = '/usr/bin/afconvert';
/** afconvert argument list (no shell): WAVE, 16-bit little-endian PCM at 16 kHz, one channel. */
const afconvertArgs = (src, dst) => ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', src, dst];

/** GET with an optional Range header; resolves { status, headers, stream } (follows redirects). */
function getStream(url, headers, redirects = 5) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode || 0) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(getStream(new URL(res.headers.location, url).toString(), headers, redirects - 1));
        return;
      }
      resolve({ status: res.statusCode || 0, headers: res.headers, stream: res });
    });
    req.on('error', reject);
  });
}

/**
 * @param {{ userData: string, binary: string, emit?: (payload: object) => void, uiLang?: () => string, deps?: any }} o
 *   deps (tests): { spawn, getStream, freePort, probeBinary, request, execFile, models, vad, idleMs, startMs, platform, modelOk }
 */
function createStt({ userData, binary, emit = () => {}, uiLang = () => 'tr', deps = {} }) {
  const spawn = deps.spawn || childProcess.spawn;
  const fetchStream = deps.getStream || getStream;
  const getPort = deps.freePort || freePort;
  const probe = deps.probeBinary || probeBinary;
  const request = deps.request || httpRequest;
  const runFile = deps.execFile || ((file, args) => new Promise((resolve, reject) => {
    childProcess.execFile(file, args, { shell: false, timeout: 600000, windowsHide: true }, (err) => (err ? reject(err) : resolve(undefined)));
  }));
  const models = deps.models || C.MODELS;
  const vadModel = deps.vad || C.VAD_MODEL;
  const checkFile = deps.modelOk || (async (file, m) => {
    try { if (fs.statSync(file).size !== m.size) return false; } catch { return false; }
    return (await VC.sha256File(file)) === m.sha256;
  });
  const idleMs = deps.idleMs ?? VC.IDLE_MS;
  const startMs = deps.startMs ?? 120000;
  const useSocket = (deps.platform || process.platform) !== 'win32';
  const dirs = { meetings: deps.meetingsModelsDir || path.join(userData, 'meetings-models'), voice: deps.voiceModelsDir || path.join(userData, 'voice', 'models') };
  const runDir = path.join(userData, 'meetings-run');

  const entry = (id) => (id === 'vad' ? vadModel : Object.hasOwn(models, id) ? models[id] : null);
  const fileOf = (id) => path.join(dirs[entry(id).dir], entry(id).file);
  const present = (id) => { try { return fs.statSync(fileOf(id)).size === entry(id).size; } catch { return false; } };
  const alive = (p) => p && p.exitCode === null && p.signalCode == null && !p.killed;

  /** @type {Map<string, { got: number, promise: Promise<string> }>} */
  const downloads = new Map();
  const verified = new Set();
  let server = null; let startingProc = null; let generation = 0; let starting = null; let idleTimer = null; let binaryState = null;
  /** @type {Promise<any>} */
  let chain = Promise.resolve();

  function modelStatus() {
    const out = { models: {}, vad: { present: present('vad') } };
    for (const id of Object.keys(models)) {
      const d = downloads.get(id);
      out.models[id] = { present: present(id), size: models[id].size, ...(d ? { downloading: true, got: d.got } : {}) };
    }
    return out;
  }

  /** Downloads model `id` ('vad' for the VAD model); resumes a `.part` file with a Range request. */
  function download(id, /** @type {(p: { got: number, total: number }) => void} */ onProgress = () => {}) {
    const m = entry(id);
    if (!m) return Promise.reject(new Error('model'));
    if (present(id)) return Promise.resolve(fileOf(id));
    if (downloads.has(id)) return downloads.get(id).promise;
    const state = { got: 0, promise: null };
    state.promise = (async () => {
      fs.mkdirSync(dirs[m.dir], { recursive: true });
      const final = fileOf(id); const part = `${final}.part`;
      let have = 0;
      try { have = fs.statSync(part).size; } catch {}
      if (have > m.size) { fs.rmSync(part, { force: true }); have = 0; }
      const url = deps.urlFor ? deps.urlFor(m) : C.modelUrl(m);
      const res = await fetchStream(url, have ? { Range: `bytes=${have}-` } : {});
      if (res.status !== 200 && res.status !== 206) { res.stream.resume(); throw new Error(`download: HTTP ${res.status}`); }
      const resumed = res.status === 206 && have > 0;
      const hash = crypto.createHash('sha256');
      if (resumed) await new Promise((resolve, reject) => fs.createReadStream(part).on('data', (d) => hash.update(d)).on('error', reject).on('end', () => resolve(undefined)));
      else have = 0;
      const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w', mode: 0o600 });
      let got = have; let shown = -1;
      try {
        for await (const chunk of res.stream) {
          const b = Buffer.from(chunk);
          hash.update(b); got += b.length; state.got = got;
          if (!out.write(b)) await new Promise((r) => out.once('drain', () => r(undefined)));
          const pct = Math.floor((got / m.size) * 100);
          if (pct !== shown) { shown = pct; emit({ phase: 'download', model: id, got, total: m.size }); onProgress({ got, total: m.size }); }
        }
      } finally {
        await new Promise((r) => out.end(() => r(undefined)));
      }
      if (got !== m.size || hash.digest('hex') !== m.sha256) { fs.rmSync(part, { force: true }); throw new Error('checksum'); }
      renameRetry(part, final);
      verified.add(id);
      emit({ phase: 'downloaded', model: id });
      return final;
    })();
    downloads.set(id, state);
    state.promise.finally(() => downloads.delete(id)).catch(() => {});
    return state.promise;
  }

  /** The model file, present and with its sha256 checked once per run (a damaged file is removed). */
  async function verifiedModel(id) {
    if (!present(id)) throw new Error('model-missing');
    if (!verified.has(id)) {
      if (!(await checkFile(fileOf(id), entry(id)))) { fs.rmSync(fileOf(id), { force: true }); throw new Error('checksum'); }
      verified.add(id);
    }
    return fileOf(id);
  }

  function remove(id) {
    const m = entry(id);
    if (!m) return { ok: false, reason: 'unknown' };
    if (m.dir === 'voice') return { ok: false, reason: 'shared' };   // owned by voice input
    if (downloads.has(id)) return { ok: false, reason: 'downloading' };
    stopServer();
    fs.rmSync(fileOf(id), { force: true });
    fs.rmSync(`${fileOf(id)}.part`, { force: true });
    verified.delete(id);
    return { ok: true };
  }

  function stopServer() {
    clearTimeout(idleTimer); idleTimer = null; generation++;
    if (startingProc) { try { startingProc.kill(); } catch {} startingProc = null; }
    if (server) { try { server.proc.kill(); } catch {} server = null; }
  }
  function touch() {
    clearTimeout(idleTimer);
    if (!server) return;
    idleTimer = setTimeout(stopServer, idleMs);
    idleTimer.unref?.();
  }
  function dropSocket(ep) {
    if (!ep.socketPath) return;
    fs.rmSync(ep.socketPath, { force: true });
    if (path.basename(path.dirname(ep.socketPath)).startsWith('aom-')) fs.rmSync(path.dirname(ep.socketPath), { recursive: true, force: true });
  }
  function socketPath() {
    let dir = runDir;
    const name = `ws-${crypto.randomBytes(6).toString('hex')}.sock`;
    if (path.join(dir, name).length > VC.SOCKET_PATH_MAX) dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aom-'));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    return path.join(dir, name);
  }

  function launch(file, vadFile, endpoint, gen) {
    return new Promise((resolve, reject) => {
      if (gen !== generation) { reject(new Error('cancelled')); return; }
      const host = endpoint.socketPath || '127.0.0.1';
      const args = C.serverArgs({ modelPath: file, vadPath: vadFile, host, port: endpoint.port || 8080, lang: 'auto', threads: Math.min(8, Math.max(1, os.cpus().length - 2)) });
      const proc = spawn(binary, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      startingProc = proc;
      let log = ''; let done = false;
      const finish = (err) => {
        if (done) return;
        done = true; clearTimeout(timer);
        if (startingProc === proc) startingProc = null;
        if (err) { try { proc.kill(); } catch {} reject(err); } else resolve(proc);
      };
      const fail = (msg) => { const e = new Error(gen === generation ? msg : 'cancelled'); /** @type {any} */ (e).bind = VC.bindFailed(log); return e; };
      const timer = setTimeout(() => finish(fail('server did not start')), startMs);
      const onData = (d) => { log = (log + d).slice(-4000); };
      proc.stdout?.on('data', onData); proc.stderr?.on('data', onData);
      proc.on('error', (e) => finish(fail(String(e?.message || e))));
      proc.on('exit', () => finish(fail(`server exited: ${log.split('\n').slice(-3).join(' ')}`)));
      (async () => {
        while (!done) {
          await new Promise((r) => setTimeout(r, 300));
          if (done) return;
          let page = '';
          try { page = (await request(endpoint, { method: 'GET', path: '/', timeoutMs: 1000 })).body.toString('utf8'); } catch { continue; }
          if (!/Whisper\.cpp Server/.test(page)) continue;
          if (!endpoint.socketPath) await new Promise((r) => setTimeout(r, 400));
          if (!done && alive(proc)) finish(gen === generation ? null : new Error('cancelled'));
        }
      })();
    });
  }

  async function ensureServer(id) {
    if (server && server.model === id && alive(server.proc)) return server;
    if (starting) return starting;
    starting = (async () => {
      if (server) { try { server.proc.kill(); } catch {} server = null; }
      const gen = generation;
      if (binaryState !== 'ok') binaryState = await probe(binary);
      if (binaryState !== 'ok') throw new Error(binaryState);
      const file = await verifiedModel(id);
      if (!present('vad')) await download('vad');
      const vadFile = await verifiedModel('vad');
      if (gen !== generation) throw new Error('cancelled');
      emit({ phase: 'starting' });
      for (let attempt = 0; ; attempt++) {
        const endpoint = useSocket ? { socketPath: socketPath() } : { port: await getPort() };
        if (gen !== generation) throw new Error('cancelled');
        try {
          const proc = await launch(file, vadFile, endpoint, gen);
          const s = { proc, endpoint, model: id };
          proc.on('exit', () => { if (server === s) server = null; dropSocket(endpoint); });
          server = s;
          return s;
        } catch (e) {
          dropSocket(endpoint);
          if (String(e?.message) === 'cancelled' || gen !== generation) throw new Error('cancelled');
          if (useSocket || !e?.bind || attempt >= 2) throw e;
        }
      }
    })();
    try { return await starting; } finally { starting = null; }
  }

  /** One /inference request; a server that died in between is started once more. */
  async function infer(modelId, wav, language, prompt) {
    const once = async (s) => {
      if (!alive(s.proc) || server !== s) throw new Error('server gone');
      const fields = { response_format: 'verbose_json', temperature: '0', language };
      if (prompt) fields.prompt = prompt;
      const { body, contentType } = VC.multipartBody(fields, { field: 'file', name: 'slice.wav', type: 'audio/wav', data: wav });
      const res = await request(s.endpoint, { method: 'POST', path: '/inference', body, headers: { 'Content-Type': contentType }, timeoutMs: C.REQUEST_TIMEOUT_MS });
      if (res.status !== 200) throw new Error(`inference: HTTP ${res.status}`);
      let json = null;
      try { json = JSON.parse(res.body.toString('utf8')); } catch {}
      if (!json || typeof json !== 'object') throw new Error('not whisper-server');
      return json;
    };
    try { return await once(await ensureServer(modelId)); } catch (e) {
      if (String(e?.message) !== 'server gone') throw e;
      return once(await ensureServer(modelId));
    }
  }

  /** Reads `[startByte, endByte)` of the PCM data of a channel file as a complete WAV. */
  function readSlice(fd, info, startByte, endByte) {
    const len = Math.max(0, Math.min(endByte, info.dataBytes) - startByte);
    const pcm = Buffer.alloc(len);
    fs.readSync(fd, pcm, 0, len, info.dataOffset + startByte);
    return Buffer.concat([VC.wavHeader(len), pcm]);
  }
  function openChannel(file) {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(Math.min(4096, fs.fstatSync(fd).size));
      fs.readSync(fd, head, 0, head.length, 0);
      const size = fs.fstatSync(fd).size;
      const info = C.parseWav(head, size);
      info.dataBytes = Math.min(info.dataBytes, size - info.dataOffset);   // header may claim more than was written
      info.dataBytes -= info.dataBytes % 2;
      return { fd, info, durationSec: info.dataBytes / C.BYTES_PER_SEC };
    } catch (e) { fs.closeSync(fd); throw e; }
  }

  /** phone/*.m4a → phone.wav (afconvert per chunk, then the PCM joined under one header). */
  async function convertPhone(dir) {
    const pdir = path.join(dir, 'phone');
    let declared = 0;
    try { declared = Number(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).chunks) || 0; } catch { /* no meta: take every chunk */ }
    const chunks = fs.readdirSync(pdir).filter((f) => /\.m4a$/i.test(f)).sort()
      .filter((f) => { const n = f.match(/^chunk-(\d+)\.m4a$/i); return !declared || !n || Number(n[1]) <= declared; });
    if (!chunks.length) throw new Error('no-audio');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aom-ph-'));
    try {
      const pcms = [];
      for (let i = 0; i < chunks.length; i++) {
        const dst = path.join(tmp, `c${i}.wav`);
        await runFile(AFCONVERT, afconvertArgs(path.join(pdir, chunks[i]), dst));
        const buf = fs.readFileSync(dst);
        const info = C.parseWav(buf);
        pcms.push(buf.subarray(info.dataOffset, info.dataOffset + info.dataBytes));
      }
      const pcm = Buffer.concat(pcms);
      const out = path.join(dir, 'phone.wav');
      fs.writeFileSync(`${out}.tmp`, Buffer.concat([VC.wavHeader(pcm.length), pcm]), { mode: 0o600 });
      renameRetry(`${out}.tmp`, out);
      return out;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  function readMeta(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch { return {}; } }

  async function run(dir, opts) {
    const meta = readMeta(dir);
    let channels = Array.isArray(meta.channels) && meta.channels.length ? meta.channels.filter((c) => ['mic', 'system', 'phone'].includes(c)) : ['mic', 'system', 'phone'];
    if (channels.includes('phone') || (!meta.channels && fs.existsSync(path.join(dir, 'phone')))) {
      if (fs.existsSync(path.join(dir, 'phone'))) await convertPhone(dir);
    }
    // Compressed meetings only keep <ch>.m4a: decode to a temp WAV for this run (deleted in the finally below).
    const decoded = [];
    const files = {};
    try {
      for (const c of channels.slice()) {
        const w = await AU.ensureWav(dir, c, { run: runFile });
        if (!w) { channels = channels.filter((x) => x !== c); continue; }
        files[c] = w.file; decoded.push(w);
      }
      return await runWith(dir, opts, meta, channels, files);
    } finally { for (const w of decoded) w.cleanup(); }
  }

  async function runWith(dir, opts, meta, channels, files) {
    if (!channels.length) throw new Error('no-audio');
    const modelId = opts.model && entry(opts.model) ? opts.model : (present(C.DEFAULT_MODEL) ? C.DEFAULT_MODEL : present(C.FAST_MODEL) ? C.FAST_MODEL : C.DEFAULT_MODEL);
    const setting = C.LANGS.includes(opts.lang) ? opts.lang : (C.LANGS.includes(meta.lang) ? meta.lang : 'auto');
    const prompt = C.sanitizePrompt(opts.prompt != null ? opts.prompt : meta.prompt);
    const open = channels.map((ch) => ({ ch, ...openChannel(files[ch]) }));
    clearTimeout(idleTimer); idleTimer = null;
    try {
      const total = open.reduce((a, c) => a + c.durationSec, 0);
      let done = 0; let lastEmit = 0;
      const progress = (force) => {
        const now = Date.now();
        if (!force && now - lastEmit < 1000) return;
        lastEmit = now;
        const p = total > 0 ? Math.min(1, done / total) : 1;
        try { opts.onProgress?.(p); } catch {}
        emit({ phase: 'transcribing', progress: p });
      };
      await ensureServer(modelId);   // fails early (model-missing, no-binary) before any audio is read
      // language: fixed by the setting, or voted by windows with speech spread over the whole recording
      let lang = setting;
      if (setting === 'auto') {
        const detections = [];
        for (const part of C.autoWindowParts(Math.max(...open.map((c) => c.durationSec)))) {
          const from = Math.floor(part.startSec * C.SAMPLE_RATE) * 2;
          const to = Math.floor(Math.min(part.endSec, part.startSec + C.SLICE_SEC) * C.SAMPLE_RATE) * 2;
          const head = open.map((c) => {
            const b = Buffer.alloc(Math.max(0, Math.min(to, c.info.dataBytes) - from)); fs.readSync(c.fd, b, 0, b.length, c.info.dataOffset + from);
            return { ch: c.ch, pcm: b };
          });
          const w = C.autoWindow(head);
          if (!w) continue;
          const c = open.find((x) => x.ch === w.ch);
          const wav = readSlice(c.fd, c.info, from + Math.floor(w.startSec * C.SAMPLE_RATE) * 2, from + Math.floor(w.endSec * C.SAMPLE_RATE) * 2);
          const json = await infer(modelId, wav, 'auto', prompt);
          // an unsure guess (greetings, noise, mixed speech) does not vote
          if (!(json.detected_language_probability < 0.5)) detections.push(json.language || json.detected_language);
        }
        lang = C.voteLanguage(detections, opts.uiLang || uiLang());
      }
      const perChannel = {};
      for (const c of open) {
        const segs = [];
        for (const sl of C.slices(c.durationSec)) {
          const wav = readSlice(c.fd, c.info, sl.startByte, sl.endByte);
          const parsed = C.parseVerbose(await infer(modelId, wav, lang, prompt), sl.startSec);
          segs.push(...(sl.index ? C.dropOverlap(parsed.segments, sl.startSec) : parsed.segments));
          done += sl.index ? sl.endSec - sl.startSec - C.OVERLAP_SEC : sl.endSec - sl.startSec;
          progress(false);
        }
        perChannel[c.ch] = C.filterHallucinations(segs);
      }
      progress(true);
      const segments = perChannel.phone && !perChannel.mic && !perChannel.system
        ? C.phoneSegments(perChannel.phone)
        : C.mergeChannels(perChannel.mic, perChannel.system);
      const transcript = C.buildTranscript({ model: modelId, lang, segments });
      const file = path.join(dir, 'transcript.json');
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(transcript), { mode: 0o600 });
      renameRetry(`${file}.tmp`, file);
      return { ok: true, transcript };
    } finally {
      for (const c of open) { try { fs.closeSync(c.fd); } catch {} }
      touch();
      emit({ phase: 'idle' });
    }
  }

  /** `transcribe(dir, { lang, prompt, model?, uiLang?, onProgress })` → { ok:true, transcript } (throws on failure); one job at a time. */
  function transcribe(dir, opts = {}) {
    const job = chain.then(() => run(dir, opts));
    chain = job.catch(() => {});
    return job;
  }

  return { transcribe, modelStatus, download, remove, stop: stopServer, convertPhone, _state: () => ({ server, downloads: downloads.size }) };
}

module.exports = { createStt, afconvertArgs, AFCONVERT, getStream };
