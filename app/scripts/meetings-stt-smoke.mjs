#!/usr/bin/env node
// Smoke run of the Meetings transcription with the real whisper-server and model.
// Usage: node app/scripts/meetings-stt-smoke.mjs <meeting dir> [--model large-v3|large-v3-turbo-q5_0] [--models-dir <dir with ggml-*.bin>]
// The meeting folder is copied to a temp folder first (the fixture stays untouched). Models are looked up in
// --models-dir (symlinked into a temp userData), else in the app's userData. The VAD model is downloaded when missing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createStt } = require('../src/meetings/stt.js');
const VC = require('../src/voice-core.js');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const src = args.find((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--')));
if (!src) { console.error('usage: meetings-stt-smoke.mjs <meeting dir> [--model id] [--models-dir dir]'); process.exit(2); }

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aom-smoke-'));
const dir = path.join(work, 'meeting');
fs.cpSync(path.resolve(src), dir, { recursive: true });
const userData = path.join(work, 'ud');
const modelsDir = path.join(userData, 'meetings-models');
fs.mkdirSync(modelsDir, { recursive: true });
const from = opt('--models-dir');
if (from) for (const f of fs.readdirSync(from)) if (/^ggml-.*\.bin$/.test(f)) fs.symlinkSync(path.resolve(from, f), path.join(modelsDir, f));

const binary = VC.binaryPath({ packaged: false, resourcesPath: '', appDir, platform: process.platform, arch: process.arch });
const stt = createStt({ userData, binary, emit: () => {}, uiLang: () => 'tr', deps: { voiceModelsDir: modelsDir } });
const model = opt('--model') || undefined;
const t0 = Date.now();
let lastPct = -1;
try {
  const r = await stt.transcribe(dir, { lang: 'auto', model, onProgress: (p) => { const pc = Math.round(p * 100); if (pc !== lastPct) { lastPct = pc; console.error(`progress ${pc}%`); } } });
  const t = r.transcript;
  console.log(`model=${t.model} lang=${t.lang} segments=${t.segments.length} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const who = { mic: 'Me', system: 'Others', phone: 'Speaker' };
  const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  for (const s of t.segments) console.log(`[${mmss(s.start)}-${mmss(s.end)}] ${who[s.ch]}${s.dup ? ' (dup)' : ''}: ${s.text}`);
} catch (e) {
  console.error('smoke failed:', e?.message || e);
  process.exitCode = 1;
} finally {
  stt.stop();
  fs.rmSync(work, { recursive: true, force: true });
}
