import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLang, pickVoice } from '../src/voice-tts.mjs';

const v = (name, lang, extra = {}) => ({ name, lang, voiceURI: name, localService: true, ...extra });
test('pickVoice: Premium and Enhanced beat the plain voice, Yelda is the Turkish fallback', () => {
  const voices = [v('Yelda', 'tr-TR'), v('Yelda (Enhanced)', 'tr-TR'), v('Samantha', 'en-US'), v('Zoe (Premium)', 'en-US'), v('Anna', 'de-DE')];
  assert.equal(pickVoice(voices, 'tr').name, 'Yelda (Enhanced)');
  assert.equal(pickVoice(voices, 'en').name, 'Zoe (Premium)');
  assert.equal(pickVoice(voices.filter((x) => x.name !== 'Yelda (Enhanced)'), 'tr').name, 'Yelda');
  assert.equal(pickVoice([v('Anna', 'de-DE')], 'tr'), null);
  assert.equal(pickVoice([v('Bad News', 'en-US'), v('Fred', 'en-US'), v('Alex', 'en-US')], 'en').name, 'Alex');
});
test('pickVoice: a saved voice wins when installed', () => {
  const voices = [v('Yelda (Enhanced)', 'tr-TR'), v('Yelda', 'tr-TR')];
  assert.equal(pickVoice(voices, 'tr', 'Yelda').name, 'Yelda');
  assert.equal(pickVoice(voices, 'tr', 'Gone').name, 'Yelda (Enhanced)');
});
test('detectLang: Turkish letters or words, English words, else the app language', () => {
  assert.equal(detectLang('Başlayayım mı?', 'en'), 'tr');
  assert.equal(detectLang('Shall I start?', 'tr'), 'en');
  assert.equal(detectLang('Okay', 'tr'), 'tr');
  assert.equal(detectLang('Okay', 'en'), 'en');
});
