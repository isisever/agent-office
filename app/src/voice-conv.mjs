// Voice conversation: pure helpers for the orb and the Settings rows (tested with node --test test/voice-conv.test.mjs).
import { pickVoice } from './voice-tts.mjs';

export const RATE_MIN = 0.7;
export const RATE_MAX = 1.5;
export const RATE_DEFAULT = 1;

/** The speaking rate as a number inside the slider's range (anything else becomes the default). */
export function clampRate(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return RATE_DEFAULT;
  return Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(n * 20) / 20));
}

/** The orb's visual state for a voice-state model: 'idle' | 'listening' | 'thinking' | 'speaking'. */
export function orbState(model) {
  const s = model?.state;
  return s === 'listening' || s === 'thinking' || s === 'speaking' ? s : 'idle';
}

/** Duration in ms of a block of 16 kHz mono samples. */
export const blockMs = (samples) => (samples / 16000) * 1000;

/**
 * The voices for the picker: only Turkish and English ones, Turkish first, each language best first
 * (the order pickVoice would choose). Each entry is { value (voiceURI), label, lang }.
 */
export function voiceOptions(voices) {
  const out = [];
  for (const lang of ['tr', 'en']) {
    let rest = (voices || []).filter((v) => String(v.lang || '').toLowerCase().replace('_', '-').startsWith(lang));
    while (rest.length) {
      const best = pickVoice(rest, lang);
      if (!best) break;
      out.push({ value: best.voiceURI || best.name, label: `${best.name} (${String(best.lang).replace('_', '-')})`, lang });
      rest = rest.filter((v) => v !== best);
    }
  }
  return out;
}
