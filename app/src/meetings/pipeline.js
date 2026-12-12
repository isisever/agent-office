'use strict';
// Meetings pipeline (WP3): queued -> transcribing -> analyzing -> ready | failed, one meeting at a time.
// Everything outside this file is injected (store/stt from WP1/WP2, the claude runner from main.js) so tests use fakes.
const fs = require('fs');
const path = require('path');
const AC = require('./analysis-core.js');
const SO = require('./screen-ocr.js');
const DZ = require('./diarize.js');
const AU = require('./audio.js');

const ANALYSIS_TIMEOUT_MS = 300000;
const ACTIVE = ['queued', 'transcribing', 'diarizing', 'analyzing'];

function writeFile0600(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * deps: { store, stt, runClaudeInput(account, args, input, { cwd, timeout }), account(), jsonSchemaArgs(schema),
 *         runDir() -> absolute meetings-run/claude folder, settings() -> { analysisModel }, emit(meta), keepAwake?(), now? }
 */
function create(deps) {
  const { store, stt } = deps;
  const queue = [];
  let current = null;
  let draining = false;

  const row = (m) => m && ({ id: m.id, title: m.title, createdAt: m.createdAt, durationMs: m.durationMs, source: m.source, state: m.state, progress: m.progress, error: m.error, channels: m.channels });
  const patch = (id, p) => { const m = store.update(id, p); deps.emit?.(row(m)); return m; };
  const log = (id, line) => { try { fs.appendFileSync(path.join(store.dirOf(id), 'pipeline.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 }); } catch { /* the log is best effort */ } };

  function claudeArgs(promptFile, model) {
    return ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands',
      '--model', model, '--system-prompt-file', promptFile, ...deps.jsonSchemaArgs(AC.SCHEMA)];
  }

  function readTranscript(dir) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'transcript.json'), 'utf8')); } catch { return null; }
  }

  async function analyze(id, meta, dir, transcript) {
    const input = AC.analysisInput(transcript, AC.speakersOf(meta), transcript.lang || meta.detectedLang || meta.lang);
    const screen = SO.promptSection(SO.readEntries(dir));
    if (!input.ok) { patch(id, { state: 'failed', error: input.error, progress: undefined }); log(id, `analysis failed: ${input.error}`); return; }
    patch(id, { state: 'analyzing', error: undefined, progress: 0 });
    log(id, 'analyzing');
    const promptFile = path.join(dir, 'analysis-system.md');
    writeFile0600(promptFile, AC.systemPrompt({ lang: transcript.lang || meta.detectedLang || meta.lang, speakers: AC.speakersOf(meta), transcript, hasScreen: !!screen, title: meta.title, date: meta.createdAt ? new Date(meta.createdAt).toISOString().slice(0, 10) : '' }));
    const cwd = deps.runDir();
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const model = String(deps.settings?.().analysisModel || 'sonnet');
    const { err, stdout } = await deps.runClaudeInput(deps.account(), claudeArgs(promptFile, model), screen ? `${input.text}\n\n${screen}` : input.text, { cwd, timeout: ANALYSIS_TIMEOUT_MS });
    if (err?.code === 127) { patch(id, { state: 'failed', error: 'no-claude' }); log(id, 'analysis failed: no-claude'); return; }
    if (err?.code === 'ETIMEDOUT') { patch(id, { state: 'failed', error: 'timeout' }); log(id, 'analysis failed: timeout'); return; }
    const analysis = AC.parseReply(stdout);
    if (analysis.error) { patch(id, { state: 'failed', error: 'failed' }); log(id, 'analysis failed: no usable reply'); return; }
    const fresh = store.get(id) || meta;
    writeFile0600(path.join(dir, 'analysis.json'), JSON.stringify({ v: 1, ...analysis }, null, 2));
    writeFile0600(path.join(dir, 'summary.md'), AC.renderSummary(analysis, fresh));
    patch(id, { state: 'ready', error: undefined, progress: 1, analysisStale: false, detectedLang: analysis.language || fresh.detectedLang });
    log(id, 'ready');
  }

  /** NON-FATAL: any failure or missing model keeps the transcript as it is (no `spk`) and the pipeline goes on. */
  /** resetPicks: a re-diarize renumbers the speakers, so speaker choices are dropped only once new turns exist (removed segments, spkManual -1, stay). */
  async function diarizeStep(id, meta, dir, transcript, resetPicks = false) {
    if (!deps.diarize || !transcript.segments?.some((s) => s?.ch === 'system')) return transcript;
    try {
      patch(id, { state: 'diarizing', error: undefined, progress: 0 });
      log(id, 'diarizing');
      const turns = await deps.diarize.run(dir, { numSpeakers: meta.speakerCount, onProgress: (p) => { try { patch(id, { progress: Math.max(0, Math.min(1, p.total ? p.got / p.total : 0)) }); } catch { /* meeting removed */ } } });
      if (!turns) { log(id, 'diarizing skipped: no audio or models'); return transcript; }
      // work on a copy: if the write fails, the caller keeps the untouched transcript
      const base = resetPicks ? { ...transcript, segments: (transcript.segments || []).map((s) => { if (!(s?.spkManual > 0)) return s; const { spkManual, ...rest } = s; return rest; }) } : transcript;
      const next = DZ.assignSpeakers(base, turns);
      writeFile0600(path.join(dir, 'transcript.json'), JSON.stringify(next));
      if (resetPicks) patch(id, { excludedSpeakers: [], analysisStale: true, qaCutoff: Date.now() });
      return next;
    } catch (err) {
      log(id, `diarizing skipped: ${String(err?.message || err).slice(0, 200)}`);
      return transcript;
    }
  }

  async function run(job) {
    const { id } = job;
    let meta = store.get(id);
    if (!meta) return;
    const dir = store.dirOf(id);
    try {
      let transcript = job.from === 'transcribe' ? null : readTranscript(dir);
      let fresh = false;
      if (!transcript) {
        patch(id, { state: 'transcribing', error: undefined, progress: 0 });
        log(id, 'transcribing');
        meta = store.get(id) || meta;
        await stt.transcribe(dir, { lang: meta.lang, prompt: meta.prompt, onProgress: (p) => { try { patch(id, { progress: Math.max(0, Math.min(1, Number(p) || 0)) }); } catch { /* meeting removed */ } } });
        transcript = readTranscript(dir);
        if (!transcript) throw Object.assign(new Error('no transcript'), { reason: 'stt-failed' });
        fresh = true;
        patch(id, { excludedSpeakers: [] });   // the old exclusions belong to the old transcript; cleared only once a new one exists
      }
      meta = store.get(id) || meta;
      if (fresh || job.from === 'diarize') { transcript = await diarizeStep(id, meta, dir, transcript, job.from === 'diarize' && job.resetPicks === true); meta = store.get(id) || meta; }
      await analyze(id, meta, dir, transcript);
      if (store.get(id)?.state === 'ready') await AU.compressMeeting(dir, { run: deps.audioRun, log: (line) => log(id, line) }).catch((e) => log(id, `audio compression error: ${e?.message}`));
    } catch (err) {
      const reason = typeof err?.reason === 'string' ? err.reason : err?.code === 'ENOENT' ? 'missing-audio' : 'stt-failed';
      log(id, `failed: ${reason}`);
      try { patch(id, { state: 'failed', error: reason }); } catch { /* removed meanwhile */ }
    }
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        current = job.id;
        deps.keepAwake?.();
        try { await run(job); } finally { current = null; deps.keepAwake?.(); }
      }
    } finally { draining = false; }
  }

  return {
    /** from: 'transcribe' (default) runs STT, diarization, analysis; 'diarize' reuses transcript.json and redoes diarization + analysis; 'analyze' only analysis. */
    enqueue(id, opts = {}) {
      if (queue.some((j) => j.id === id) || current === id) return false;
      const from = opts.from === 'analyze' || opts.from === 'diarize' ? opts.from : 'transcribe';
      patch(id, { state: 'queued', error: undefined, progress: 0 });
      queue.push({ id, from, resetPicks: opts.resetPicks === true });
      void drain();
      return true;
    },
    /** True while this meeting is queued or running (the audio migration must not touch it). */
    isBusy(id) { return current === id || queue.some((j) => j.id === id); },
    status() { return { current, queued: queue.map((j) => j.id), busy: Boolean(current) || queue.length > 0 }; },
    /** App start: queued/transcribing/analyzing meetings go back in the queue (analysis resumes from a finished transcript). */
    requeueOnStart() {
      const n = [];
      for (const m of store.list()) {
        if (!ACTIVE.includes(m.state)) continue;
        const dir = store.dirOf(m.id);
        const from = readTranscript(dir) ? (m.state === 'diarizing' ? 'diarize' : m.state === 'analyzing' ? 'analyze' : 'transcribe') : 'transcribe';
        if (this.enqueue(m.id, { from })) n.push(m.id);
      }
      return n;
    },
    idle: () => (draining ? new Promise((r) => { const t = setInterval(() => { if (!draining) { clearInterval(t); r(); } }, 5); }) : Promise.resolve()),
  };
}

module.exports = { create, ACTIVE, ANALYSIS_TIMEOUT_MS };
