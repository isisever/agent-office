// Voice conversation: which system voice speaks (pure; tested with node --test test/voice-tts.test.mjs).

/** 'tr' or 'en' for a reply: Turkish letters or common Turkish words win, else the app language, else English. */
export function detectLang(text, fallback = 'en') {
  const s = String(text || '');
  if (/[çğıöşüÇĞİÖŞÜ]/.test(s) || /\b(ve|bir|bu|mı|mi|ile|için|değil|evet|hayır|tamam)\b/i.test(s)) return 'tr';
  return String(fallback).startsWith('tr') && !/[a-z]{3,}/i.test(s) ? 'tr' : (/\b(the|and|is|shall|you|yes)\b/i.test(s) ? 'en' : (String(fallback).startsWith('tr') ? 'tr' : 'en'));
}

/**
 * The best installed voice for `lang` ('tr' | 'en'): Premium / Enhanced / Siri first, then Yelda for Turkish, then a local
 * voice, then any voice of the language. `voices` are SpeechSynthesisVoice-like { name, lang, localService, default }.
 * `want` (a saved voiceURI or name) wins when it is installed and of that language.
 */
export function pickVoice(voices, lang, want = '') {
  const list = (voices || []).filter((v) => String(v.lang || '').toLowerCase().replace('_', '-').startsWith(lang));
  if (!list.length) return null;
  const saved = want && list.find((v) => v.voiceURI === want || v.name === want);
  if (saved) return saved;
  const score = (v) => {
    const n = `${v.name} ${v.voiceURI || ''}`;
    let s = 0;
    if (/premium/i.test(n)) s += 100;
    else if (/enhanced|gelişmiş|genişletilmiş/i.test(n)) s += 80;
    else if (/siri/i.test(n)) s += 60;
    if (lang === 'tr' && /yelda/i.test(n)) s += 40;
    if (lang === 'tr' && String(v.lang).toLowerCase().replace('_', '-') === 'tr-tr') s += 5;
    if (lang === 'en' && /^(en-us|en-gb)$/i.test(String(v.lang).replace('_', '-'))) s += 5;
    if (v.localService) s += 10;
    if (/novelty|whisper|bad |good |bells|boing|cellos|organ|trinoids|zarvox|bubbles|jester|albert|fred|junior|kathy|ralph|superstar/i.test(n)) s -= 200;
    return s;
  };
  return [...list].sort((a, b) => score(b) - score(a))[0];
}
