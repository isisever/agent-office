#!/usr/bin/env node
// Generates the Meetings STT fixtures with macOS `say` + `afconvert` (synthetic voices, no personal data):
//   test/fixtures/meetings/sample/{mic.wav,system.wav,meta.json}  20 s, 16 kHz mono PCM16 per channel
//     mic = Turkish voice (Yelda), system = a different voice (Daniel, English), lines alternate
//   test/fixtures/meetings/sample-phone/phone/chunk-0001.m4a + meta.json  short AAC chunk (phone path)
// Usage: node test/fixtures/meetings/generate.mjs [outDir]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 16000;
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || here);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aom-fix-'));

function wavHeader(n) {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8, 'ascii'); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(n, 40);
  return b;
}
/** Speaks `text` with `voice` → raw PCM16 16 kHz mono. */
function speak(voice, text, name) {
  const aiff = path.join(tmp, `${name}.aiff`); const wav = path.join(tmp, `${name}.wav`);
  execFileSync('say', ['-v', voice, '-o', aiff, text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);
  const buf = fs.readFileSync(wav);
  const at = buf.indexOf('data') + 8;
  return buf.subarray(at);
}
function channel(lines, seconds) {
  const pcm = Buffer.alloc(seconds * RATE * 2);
  lines.forEach(([startSec, voice, text], i) => {
    const s = speak(voice, text, `l${i}-${voice}`);
    s.copy(pcm, Math.floor(startSec * RATE) * 2, 0, Math.min(s.length, pcm.length - Math.floor(startSec * RATE) * 2));
  });
  return Buffer.concat([wavHeader(pcm.length), pcm]);
}
const meta = (channels, phone = false) => JSON.stringify({ v: 1, id: phone ? 'p-00000000-0000-4000-8000-0000000000f2' : 'm-20260101-000000-a1b2', source: phone ? 'phone' : 'mac', channels, lang: 'auto', prompt: '' }, null, 2);

const sample = path.join(out, 'sample');
fs.mkdirSync(sample, { recursive: true });
fs.writeFileSync(path.join(sample, 'mic.wav'), channel([
  [1, 'Yelda', 'Merhaba, bugünkü toplantıya hoş geldiniz. Bu hafta sürüm tarihini konuşacağız.'],
  [12, 'Yelda', 'Teşekkürler, görevi bu akşam bana atayabilirsiniz.'],
], 20));
fs.writeFileSync(path.join(sample, 'system.wav'), channel([
  [7, 'Daniel', 'Thank you. The release is planned for next Friday, and the tests are green.'],
], 20));
fs.writeFileSync(path.join(sample, 'meta.json'), meta(['mic', 'system']));

const phone = path.join(out, 'sample-phone', 'phone');
fs.mkdirSync(phone, { recursive: true });
const pw = path.join(tmp, 'phone.wav');
fs.writeFileSync(pw, channel([[0.5, 'Yelda', 'Bu kısa bir telefon kaydıdır.']], 4));
execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '32000', '-c', '1', pw, path.join(phone, 'chunk-0001.m4a')]);
fs.writeFileSync(path.join(out, 'sample-phone', 'meta.json'), meta(['phone'], true));
fs.rmSync(tmp, { recursive: true, force: true });
console.log('fixtures written to', out);
