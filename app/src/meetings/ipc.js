'use strict';
/* global Response */
// Meetings IPC (WP3). Requires and calls the capture (WP1), STT (WP2) and link (WP5) registrars and owns the
// renderer-facing `meetings:*` handlers (main window only) plus the `ao-meet://` audio protocol.
// `meetings:model:*` belong to ipc-stt.js (WP2), the `meet-cap:*` capture channels to ipc-capture.js (WP1).
const fs = require('fs');
const path = require('path');
const capture = require('./ipc-capture.js');
const sttIpc = require('./ipc-stt.js');
const link = require('./ipc-link.js');
const AC = require('./analysis-core.js');
const PL = require('./pipeline.js');
const DZ = require('./diarize.js');
const AU = require('./audio.js');

const CHANNELS = ['mic', 'system', 'phone'];
const SO = require('./screen-ocr.js');
const DEFAULT_SETTINGS = { lang: 'auto', analysisModel: 'sonnet', screenText: process.platform === 'darwin', screenIntervalSec: SO.DEFAULT_INTERVAL_SEC };
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;

function cleanSettings(raw, prev = DEFAULT_SETTINGS) {
  const p = raw && typeof raw === 'object' ? raw : {};
  return {
    lang: ['auto', 'tr', 'en'].includes(p.lang) ? p.lang : prev.lang,
    analysisModel: typeof p.analysisModel === 'string' && MODEL_RE.test(p.analysisModel) ? p.analysisModel : prev.analysisModel,
    screenText: typeof p.screenText === 'boolean' ? p.screenText : prev.screenText,
    screenIntervalSec: p.screenIntervalSec === undefined ? prev.screenIntervalSec : SO.clampInterval(p.screenIntervalSec),
  };
}

/**
 * Resolves `ao-meet://<id>/<ch>` with an optional Range header to { status, headers, file?, start?, end? }.
 * Nothing but `<id>/mic|system|phone` WAV files of a valid meeting id is ever served.
 */
function resolveAudio(rawUrl, rangeHeader, store) {
  let u;
  try { u = new URL(rawUrl); } catch { return { status: 400 }; }
  if (u.protocol !== 'ao-meet:' || u.username || u.password || u.search || u.hash) return { status: 400 };
  const id = u.hostname;
  const ch = u.pathname.replace(/^\//, '');
  if (!CHANNELS.includes(ch)) return { status: 404 };
  let dir;
  try { dir = store.dirOf(id); } catch { return { status: 404 }; }
  let file = path.join(dir, `${ch}.wav`);
  let mime = 'audio/wav';
  if (!fs.existsSync(file)) { file = path.join(dir, `${ch}.m4a`); mime = 'audio/mp4'; }
  let size;
  try { const st = fs.statSync(file); if (!st.isFile()) return { status: 404 }; size = st.size; } catch { return { status: 404 }; }
  const base = { 'Content-Type': mime, 'Accept-Ranges': 'bytes' };
  if (!rangeHeader) return { status: 200, headers: { ...base, 'Content-Length': String(size) }, file, start: 0, end: size - 1 };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
  if (!m || (m[1] === '' && m[2] === '') || size === 0) return { status: 416, headers: { 'Content-Range': `bytes */${size}` } };
  let start;
  let end;
  if (m[1] === '') { const n = Number(m[2]); start = Math.max(0, size - n); end = size - 1; } else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (!(start <= end) || start >= size) return { status: 416, headers: { 'Content-Range': `bytes */${size}` } };
  return { status: 206, headers: { ...base, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` }, file, start, end };
}

/** protocol.handle('ao-meet') → web Response (streamed from disk). */
function protocolHandler(store) {
  return (request) => {
    const r = resolveAudio(request.url, request.headers.get('range'), store);
    if (!r.file) return new Response(null, { status: r.status, headers: r.headers });
    const { Readable } = require('stream');
    const body = Readable.toWeb(fs.createReadStream(r.file, { start: r.start, end: r.end }));
    return new Response(/** @type {any} */ (body), { status: r.status, headers: r.headers });
  };
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function readQa(dir) {
  try { return fs.readFileSync(path.join(dir, 'qa.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

/**
 * deps: { app, ipcMain, send, fromWin, getState, commit, runClaudeInput, A, OS, hqDispatch, linkHost, KA, protocol,
 *         dialog, shell, store, stt, captureHost, levels? } (main.js builds them; tests pass fakes).
 * → { pipeline, busy() } so main.js can feed `meetingsBusy()` and requeue at start.
 */
function register(deps) {
  const { ipcMain, store, stt, fromWin } = deps;
  const userData = deps.app.getPath('userData');
  // the capture host is created here (ipc-capture.js wires its meet-cap:* channels) unless a test hands one in
  const captureHost = deps.captureHost && typeof deps.captureHost.start === 'function' ? deps.captureHost : deps.BrowserWindow ? /** @type {any} */ (capture).register({ ...deps, userDataDir: deps.userDataDir || userData }) : null;
  deps.captureHost = captureHost;
  const settings = () => cleanSettings(deps.getState?.()?.meetings, DEFAULT_SETTINGS);
  const account = () => deps.A.accountOf(deps.getState(), null);
  const send = (ch, payload) => { try { deps.send(ch, payload); } catch { /* window gone */ } };

  /** @type {Set<(row: object) => void>} */
  const changedListeners = new Set();
  const pipeline = PL.create({
    store, stt,
    diarize: deps.diarize === undefined ? DZ.createDiarizer({ userData }) : deps.diarize,
    runClaudeInput: deps.runClaudeInput,
    account,
    uiLang: deps.uiLang,
    jsonSchemaArgs: (s) => deps.OS.jsonSchemaArgs(s),
    runDir: () => path.join(userData, 'meetings-run', 'claude'),
    settings,
    emit: (row) => { send('meetings:changed', row); for (const cb of [...changedListeners]) { try { cb(row); } catch { /* a listener must not break the pipeline */ } } },
    keepAwake: () => deps.syncKeepAwake?.(),
  });

  let watching = false;
  const levels = { watching: () => watching, emit: (l) => { if (watching) send('meetings:level', l); } };
  deps.levels = levels;   // read by ipc-capture.js (WP1): the 10 Hz level events are sent only while the view is watching

  const handle = (ch, fn) => ipcMain.handle(ch, async (e, ...a) => {
    if (!fromWin(e)) return null;
    try { return await fn(...a); } catch (err) { console.error(`${ch}:`, err?.message); return { ok: false, error: 'failed' }; }
  });
  const meta = (id) => { try { return typeof id === 'string' ? store.get(id) : null; } catch { return null; } };
  const busyMeeting = (m) => PL.ACTIVE.includes(m.state) || m.state === 'recording' || m.state === 'paused' || m.state === 'uploading';

  handle('meetings:list', () => store.list().map((m) => ({ id: m.id, title: m.title, createdAt: m.createdAt, durationMs: m.durationMs, source: m.source, state: m.state, progress: m.progress, error: m.error, channels: m.channels }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)));

  handle('meetings:get', (id) => {
    const m = meta(id);
    if (!m) return null;
    const dir = store.dirOf(id);
    return { meta: m, transcript: readJson(path.join(dir, 'transcript.json')), analysis: readJson(path.join(dir, 'analysis.json')), qa: readQa(dir), screen: SO.readEntries(dir) };
  });

  handle('meetings:start', async (opts) => {
    if (!captureHost) return { ok: false, error: 'no-capture' };
    const o = opts && typeof opts === 'object' ? opts : {};
    const r = await captureHost.start({ title: str(o.title, 200).trim(), prompt: str(o.prompt, 1000), lang: settings().lang, screen: { enabled: settings().screenText, intervalSec: settings().screenIntervalSec, stillEnabled: () => settings().screenText } });
    if (r && r.ok !== false && typeof r.id === 'string' && DZ.cleanCount(o.speakerCount)) { try { store.update(r.id, { speakerCount: DZ.cleanCount(o.speakerCount) }); } catch { /* meeting gone */ } }
    return r && typeof r === 'object' ? r : { ok: false, error: 'no-capture' };
  });
  handle('meetings:stop', async () => {
    const id = captureHost?.state?.()?.id;
    const r = await captureHost?.stop();
    const m = id ? meta(id) : null;
    if (m && m.state === 'queued') pipeline.enqueue(id);
    return r ?? { ok: false, error: 'no-capture' };
  });
  handle('meetings:screenOff', () => captureHost?.screenOff?.() || { ok: false });
  handle('meetings:pause', () => captureHost?.pause());
  handle('meetings:resume', () => captureHost?.resume());

  handle('meetings:rename', (id, title) => {
    const t = str(title, 200).replace(/\s+/g, ' ').trim();
    if (!meta(id) || !t) return { ok: false, error: 'invalid' };
    store.update(id, { title: t });
    return { ok: true };
  });
  handle('meetings:setSpeakers', (id, map) => {
    const m = meta(id);
    if (!m || !map || typeof map !== 'object') return { ok: false, error: 'invalid' };
    const speakers = { ...m.speakers };
    for (const k of ['me', 'others', 'phone']) {
      if (typeof map[k] !== 'string') continue;
      const v = map[k].replace(/\s+/g, ' ').trim().slice(0, 60);
      if (v) speakers[k] = v; else delete speakers[k]; // empty = back to the localized default
    }
    store.update(id, { speakers });
    return { ok: true, speakers };
  });
  handle('meetings:setSpeakerNames', (id, map) => {
    const m = meta(id);
    if (!m || !map || typeof map !== 'object') return { ok: false, error: 'invalid' };
    const speakerNames = { ...m.speakerNames };
    for (const [k, v] of Object.entries(map)) {
      const n = Number(k);
      if (!Number.isInteger(n) || n < 1 || n > DZ.MAX_SPEAKERS || typeof v !== 'string') continue;
      const name = v.replace(/\s+/g, ' ').trim().slice(0, 60);
      if (name) speakerNames[n] = name; else delete speakerNames[n];
    }
    store.update(id, { speakerNames });
    return { ok: true, speakerNames };
  });
  // ---- speaker corrections: every edit marks the summary stale (meta.analysisStale) so the UI offers "Re-analyze"
  const transcriptFile = (id) => path.join(store.dirOf(id), 'transcript.json');
  const saveTranscript = (id, tr) => { const f = transcriptFile(id); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(tr), { mode: 0o600 }); fs.renameSync(tmp, f); };
  const validSpk = (n) => Number.isInteger(n) && n >= 1 && n <= DZ.MAX_SPEAKERS;
  /** { m } when the meeting can be edited, else { res } with 'unknown' or 'busy'. */
  const editable = (id) => { const m = meta(id); if (!m) return { res: { ok: false, error: 'unknown' } }; return busyMeeting(m) ? { res: { ok: false, error: 'busy' } } : { m }; };

  /** Hide/show whole diarized speakers. Reversible: the transcript is never changed. `list` = the full excluded set. */
  handle('meetings:setExcludedSpeakers', (id, list) => {
    const { res } = editable(id);
    if (res) return res;
    if (!Array.isArray(list)) return { ok: false, error: 'invalid' };
    const excludedSpeakers = [...new Set(list.filter(validSpk))].sort((a, b) => a - b);
    store.update(id, { excludedSpeakers, analysisStale: true, qaCutoff: Date.now() });
    return { ok: true, excludedSpeakers };
  });
  /** spk: 1..N = assign to that speaker, -1 = leave this segment out, null = back to the diarized speaker. */
  handle('meetings:setSegmentSpeaker', (id, index, spk, start) => {
    const { res } = editable(id);
    if (res) return res;
    const tr = readJson(transcriptFile(id));
    const seg = tr?.segments?.[index];
    if (seg && seg.start !== start) return { ok: false, error: 'mismatch' };   // the transcript changed under the view
    if (!seg || seg.ch !== 'system' || !Number.isInteger(index) || !(spk === null || spk === -1 || validSpk(spk))) return { ok: false, error: 'invalid' };
    if (spk === null) delete seg.spkManual; else seg.spkManual = spk;
    saveTranscript(id, tr);
    store.update(id, { analysisStale: true, qaCutoff: Date.now() });
    return { ok: true };
  });
  /** Bulk: every system segment currently counted as speaker `from` goes to speaker `to` (stored per segment as spkManual). */
  handle('meetings:mergeSpeakers', (id, from, to) => {
    const { m, res } = editable(id);
    if (res) return res;
    const tr = readJson(transcriptFile(id));
    if (!tr || !validSpk(from) || !validSpk(to) || from === to || !Array.isArray(tr.segments)) return { ok: false, error: 'invalid' };
    let changed = 0;
    for (const s of tr.segments) if (s?.ch === 'system' && AC.effSpk(s) === from && s.spkManual !== -1) { s.spkManual = to; changed++; }
    if (changed) saveTranscript(id, tr);
    // the merged speaker no longer exists on its own: drop it from the excluded set so the segments follow `to`
    store.update(id, { excludedSpeakers: (m.excludedSpeakers || []).filter((n) => n !== from), analysisStale: true, qaCutoff: Date.now() });
    return { ok: true, changed };
  });
  /** `speakerCount` blank/0 = auto. Re-runs diarization and the analysis of an already transcribed meeting. */
  handle('meetings:rediarize', (id, count) => {
    const m = meta(id);
    if (!m) return { ok: false, error: 'unknown' };
    if (busyMeeting(m)) return { ok: false, error: 'busy' };
    // A new clustering renumbers the speakers, so speaker picks and the excluded set are dropped by the pipeline only once
    // new turns exist (a skipped or failed run keeps them); removed segments (spkManual -1) always stay.
    const prev = m.speakerCount;
    store.update(id, { speakerCount: DZ.cleanCount(count) ?? undefined });
    const ok = pipeline.enqueue(id, { from: 'diarize', resetPicks: true });
    if (!ok) store.update(id, { speakerCount: prev });
    return ok ? { ok } : { ok, error: 'busy' };
  });
  handle('meetings:remove', (id) => {
    const m = meta(id);
    if (!m) return { ok: false, error: 'unknown' };
    const stranded = m.state === 'uploading' && !linkApi?.uploadsOpen?.(id);
    if (busyMeeting(m) && !stranded) return { ok: false, error: 'busy' };
    store.remove(id);
    send('meetings:changed', { id, removed: true });
    return { ok: true };
  });
  handle('meetings:exportMd', async (id) => {
    const m = meta(id);
    if (!m) return { ok: false, error: 'unknown' };
    const dir = store.dirOf(id);
    const md = AC.exportMarkdown({ meta: m, analysis: m.analysisStale ? null : readJson(path.join(dir, 'analysis.json')), transcript: readJson(path.join(dir, 'transcript.json')) });
    const safe = (m.title || 'meeting').replace(/[^\p{L}\p{N} _.-]+/gu, '').trim().slice(0, 80) || 'meeting';
    const r = await deps.dialog.showSaveDialog({ defaultPath: `${safe}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (r.canceled || !r.filePath) return { ok: false, error: 'canceled' };
    fs.writeFileSync(r.filePath, md);
    return { ok: true, path: r.filePath };
  });

  handle('meetings:ask', async (id, q) => {
    const m = meta(id);
    const question = str(q, 2000).trim();
    if (!m || !question) return { ok: false, error: 'invalid' };
    const dir = store.dirOf(id);
    const transcript = readJson(path.join(dir, 'transcript.json'));
    if (!transcript) return { ok: false, error: 'no-transcript' };
    const input = AC.analysisInput(transcript, AC.speakersOf(m));
    if (!input.ok) return { ok: false, error: input.error };
    const qa = m.analysisStale ? [] : readQa(dir).filter((e) => !(m.qaCutoff > 0) || e.at >= m.qaCutoff);   // earlier answers may quote speakers that were since removed
    const promptFile = path.join(dir, 'qa-system.md');
    const screen = SO.promptSection(SO.readEntries(dir));
    fs.writeFileSync(promptFile, screen ? `${AC.QA_SYSTEM}\n${AC.SCREEN_NOTE}` : AC.QA_SYSTEM, { mode: 0o600 });
    const cwd = path.join(userData, 'meetings-run', 'claude');
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const args = ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--model', settings().analysisModel, '--system-prompt-file', promptFile];
    const { err, stdout } = await deps.runClaudeInput(account(), args, AC.qaInput(transcript, AC.speakersOf(m), qa, question, m.detectedLang || readJson(path.join(dir, 'analysis.json'))?.language, screen), { cwd, timeout: 300000 });
    if (err?.code === 127) return { ok: false, error: 'no-claude' };
    if (err?.code === 'ETIMEDOUT') return { ok: false, error: 'timeout' };
    const a = AC.parseAnswer(stdout);
    if (!a) return { ok: false, error: 'failed' };
    fs.appendFileSync(path.join(dir, 'qa.jsonl'), `${JSON.stringify({ q: question, a, at: Date.now() })}\n`, { mode: 0o600 });
    return { ok: true, a };
  });

  handle('meetings:sendItem', async (id, itemId, project) => {
    const m = meta(id);
    const proj = str(project, 200).trim();
    if (!m || typeof itemId !== 'string' || !proj) return { ok: false, reason: 'invalid' };
    if (m.analysisStale) return { ok: false, reason: 'stale' };   // the old summary may include removed speech
    const analysis = readJson(path.join(store.dirOf(id), 'analysis.json'));
    const item = analysis?.action_items?.find((x) => x.id === itemId);
    if (!item) return { ok: false, reason: 'unknown-item' };
    if (m.sentItems?.[itemId]) return { ok: true, taskId: m.sentItems[itemId].taskId, status: m.sentItems[itemId].status };
    const key = `${id}|${itemId}`;
    const pending = sendingItems.get(key);
    if (pending) return pending;   // a double-click joins the dispatch already in flight
    const run = dispatchItem(id, itemId, proj, item, m);
    sendingItems.set(key, run);
    try { return await run; } finally { sendingItems.delete(key); }
  });
  /** @type {Map<string, Promise<any>>} */
  const sendingItems = new Map();
  async function dispatchItem(id, itemId, proj, item, m) {
    const r = await deps.hqDispatch({ project: proj, title: item.text.slice(0, 80), task: AC.taskText(item, m), type: 'feature' }, { approved: true, consentGiven: true });
    const status = r?.status;
    if (!r || status === 'rejected' || !r.id) return { ok: false, reason: status || 'failed' };
    // re-read: another item may have been sent while this dispatch awaited
    const cur = meta(id) || m;
    store.update(id, { sentItems: { ...(cur.sentItems || {}), [itemId]: { project: proj, taskId: r.id, status, at: Date.now() } } });
    return { ok: true, taskId: r.id, status };
  }

  const rerun = (from) => (id, lang) => {
    const m = meta(id);
    if (!m) return { ok: false, error: 'unknown' };
    if (busyMeeting(m)) return { ok: false, error: 'busy' };
    // a language picked in the menu sticks to the meeting ('auto' returns it to detection). It is saved before enqueue,
    // because the job reads it at once, and restored when the job is refused.
    const picked = from === 'transcribe' && ['auto', 'tr', 'en'].includes(lang);
    if (picked) store.update(id, { lang });
    // a new transcript has new segments: speaker corrections made on the old one do not apply (the analysis re-run clears the stale flag)
    const ok = pipeline.enqueue(id, { from });
    if (!ok && picked) store.update(id, { lang: m.lang });
    if (ok && from === 'transcribe') store.update(id, { analysisStale: true, qaCutoff: Date.now() });
    return ok ? { ok } : { ok, error: 'busy' };
  };
  handle('meetings:reanalyze', rerun('analyze'));
  handle('meetings:retranscribe', rerun('transcribe'));
  handle('meetings:reveal', (id) => {
    if (!meta(id)) return { ok: false, error: 'unknown' };
    deps.shell.showItemInFolder(store.dirOf(id));
    return { ok: true };
  });
  handle('meetings:audioUrl', (id, ch) => (meta(id) && CHANNELS.includes(ch) ? `ao-meet://${id}/${ch}` : null));
  handle('meetings:watchLevels', (on) => { watching = on === true; captureHost?.watchLevels?.(watching); return { ok: true }; });
  handle('meetings:settings', () => settings());
  handle('meetings:setSettings', (p) => {
    const next = cleanSettings(p, settings());
    deps.commit({ ...deps.getState(), meetings: next });
    if (next.screenText === false) captureHost?.screenOff?.();   // honored mid-meeting too
    return next;
  });

  captureHost?.onState?.(() => { deps.syncKeepAwake?.(); });   // the host itself sends meetings:state to the window
  if (deps.protocol && store) deps.protocol.handle('ao-meet', protocolHandler(store));

  /** @type {any} */ (sttIpc).register(deps);
  // only will-quit: before-quit can still be cancelled (away mode), and killing the workers then would lose speakers
  deps.app.on?.('will-quit', DZ.killWorkers);
  deps.app.on?.('will-quit', () => captureHost?.shutdownScreen?.());   // no OCR loop or ao-ocr child outlives the app
  AU.sweepDecodeDirs();
  SO.sweepTmp();   // screen frames left behind by a crash
  /** Background, sequential, low priority: compress the WAVs of meetings that were `ready` before compression existed. */
  function startAudioMigration() {
    const t = setTimeout(() => {
      AU.migrateReady(store, { shouldStop: () => Boolean(captureHost?.isBusy?.()), isBusy: (id) => pipeline.isBusy(id) })
        .catch((e) => console.error('meetings audio migration:', e?.message));
    }, 30000);
    t.unref?.();
  }
  const linkApi = /** @type {any} */ (link).register(Object.create(deps, { pipeline: { value: pipeline }, onChanged: { value: (/** @type {(row: object) => void} */ cb) => { changedListeners.add(cb); return () => changedListeners.delete(cb); } } }));
  void Promise.resolve(deps.ready).then(() => { try { store.recoverAll?.(); } catch (e) { console.error('meetings recover:', e?.message); } pipeline.requeueOnStart(); startAudioMigration(); });
  return { pipeline, attachLink: (/** @type {any} */ l) => Boolean(linkApi?.attach?.(l)), busy: () => Boolean(captureHost?.isBusy?.()) || pipeline.status().busy };
}

module.exports = { register, resolveAudio, cleanSettings, CHANNELS };
