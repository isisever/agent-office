/* global AudioContext, AudioWorkletNode, SpeechSynthesisUtterance */
// Voice conversation (release 1.2, renderer half): an orb in the Studio composer starts a hands-free loop.
// listen -> end of speech (voice-vad) -> transcript -> chat.send(..., { voice: true }) -> thinking -> the reply's <say>
// text is spoken with speechSynthesis -> the microphone stays closed while it speaks and for 400 ms after -> listen again.
// The state machine (src/voice-state.mjs) decides; this file only does the I/O its effects ask for.
import { t, onLang } from './i18n.js';
import { initial, step } from '../src/voice-state.mjs';
import { createVad, createBargeDetector, rmsOf } from '../src/voice-vad.mjs';
import { createAudioRing } from '../src/voice-ring.mjs';
import { detectLang, pickVoice } from '../src/voice-tts.mjs';
import { clampRate, orbState, blockMs, voiceOptions } from '../src/voice-conv.mjs';

const voiceApi = () => window.agentOffice?.voice || null;
const THINK_TIMEOUT_MS = 180000;

/** @type {{ convEnabled: boolean, convVoice: string, convRate: number, convAutoListen: boolean, convVoiceBargeIn: boolean }} */
let conv = { convEnabled: false, convVoice: '', convRate: 1, convAutoListen: true, convVoiceBargeIn: false };
let model = initial();
/** @type {string} the chat the conversation talks to */
let chatId = '';
/** @type {{ id: string, stream: MediaStream, ctx: AudioContext, vad: ReturnType<typeof createVad>, barge: ReturnType<typeof createBargeDetector>, ring: ReturnType<typeof createAudioRing>, dead: boolean } | null} */
let cap = null;
let listenToken = 0;
let speechToken = 0;
let thinkTimer = 0;
let unsubscribe = null;
const orbs = new Set();
const listeners = new Set();

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, String(v));
  }
  el.append(...kids.filter((x) => x !== null && x !== undefined));
  return el;
}

function paint() {
  const s = orbState(model);
  for (const b of orbs) {
    if (!b.isConnected) { orbs.delete(b); continue; }
    const mine = b.dataset.chat === chatId && s !== 'idle';
    const st = mine ? s : 'idle';
    b.dataset.state = st;
    b.classList.toggle('error', model.state === 'error' && b.dataset.chat === chatId);
    b.setAttribute('aria-pressed', String(st !== 'idle'));
    const label = t(`voice.conv.orb.${st}`);
    b.setAttribute('aria-label', label);
    b.title = model.state === 'error' && b.dataset.chat === chatId ? t('voice.conv.error', { reason: model.error }) : label;
    b.hidden = !conv.convEnabled;
  }
  for (const f of listeners) f();
}

/** Feed one event to the machine and run the effects it asks for. */
function dispatch(ev) {
  const r = step(model, { now: Date.now(), ...ev });
  model = r.model;
  paint();
  for (const e of r.effects) run(e);
}

function run(e) {
  switch (e.type) {
    case 'listen': stopCapture(true); void startListening(); break;   // a capture left open during speech is dropped: it holds the spoken reply
    case 'stop-listen': stopCapture(true); break;
    case 'stop-speech': speechToken++; window.speechSynthesis?.cancel(); break;
    case 'send': void sendText(e.text); break;
    case 'speak': speak(e.text); break;
    default: break;   // 'drop' is silent
  }
}

function stopCapture(cancelSession) {
  listenToken++;
  const c = cap;
  cap = null;
  if (!c) return;
  c.dead = true;
  for (const tr of c.stream.getTracks()) tr.stop();
  c.ctx.close().catch(() => {});
  if (cancelSession) voiceApi()?.cancel(c.id);
}

async function startListening() {
  const token = ++listenToken;
  const wait = Math.max(0, model.gateUntil - Date.now());
  if (wait && wait < 5000) await new Promise((res) => setTimeout(res, wait));   // the half-duplex gate after speech
  const mayListen = () => model.state === 'listening' || (model.state === 'speaking' && model.bargeIn);
  if (token !== listenToken || !mayListen()) return;
  const v = voiceApi();
  const r = await v?.start().catch(() => null);
  if (token !== listenToken || !mayListen()) { if (r?.ok) v.cancel(r.id); return; }
  if (!r?.ok) { dispatch({ type: 'error', reason: r?.error || 'failed' }); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule(new URL('./voice-worklet.js', import.meta.url).href);
    const node = new AudioWorkletNode(ctx, 'voice-capture');
    const c = { id: r.id, stream, ctx, vad: createVad(), barge: createBargeDetector(), ring: createAudioRing({ maxMs: 500 }), dead: false };
    if (token !== listenToken) { for (const tr of stream.getTracks()) tr.stop(); ctx.close().catch(() => {}); v.cancel(r.id); return; }
    node.port.onmessage = (ev) => {
      if (c.dead || !(ev.data instanceof ArrayBuffer)) return;
      const pcm = new Int16Array(ev.data);
      if (model.state === 'speaking') {   // barge-in: the reply is being spoken, so only watch for sustained speech
        c.ring.push(ev.data, blockMs(pcm.length));   // nothing is streamed (the transcriber would hear the reply), but the last ~500 ms are kept
        if (c.barge.feed(rmsOf(pcm), blockMs(pcm.length))) {
          for (const b of c.ring.drain()) v.chunk(c.id, b);   // the first word was spoken before the detector fired: send it first
          c.vad = createVad();
          dispatch({ type: 'barge' });
        }
        return;
      }
      v.chunk(c.id, ev.data);
      const verdict = c.vad.feed(rmsOf(pcm), blockMs(pcm.length));
      if (verdict === 'end') void endTurn(c);
      else if (verdict === 'timeout') { stopCapture(true); dispatch({ type: 'reset' }); }   // nobody spoke: end the conversation
    };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(mute).connect(ctx.destination);
    cap = c;
  } catch (e) {
    console.error(e);
    v.cancel(r.id);
    dispatch({ type: 'error', reason: 'mic' });
  }
}

/** End of speech: close the microphone, get the transcript, give it to the machine. */
async function endTurn(c) {
  if (cap !== c) return;
  const id = c.id;
  stopCapture(false);
  const r = await voiceApi()?.stop(id, { mode: 'conversation' }).catch(() => null);
  if (model.state !== 'listening') return;
  if (!r?.ok) { dispatch({ type: 'error', reason: r?.error || 'failed' }); return; }
  dispatch({ type: 'transcript', text: r.text || '' });
  if (model.state === 'listening') void startListening();   // nothing usable was heard (empty, gate, echo): keep listening
}

/** No reply within the limit: main drops the chat's pending voice turn (a late reply must not settle the next one), then back to listening. */
function onThinkTimeout() {
  if (model.state !== 'thinking') return;
  try { void window.agentOffice.chat.abortVoice(chatId)?.catch?.(() => {}); } catch (e) { console.error(e); }
  dispatch({ type: 'reply-error', autoListen: Boolean(conv.convAutoListen) });
}

async function sendText(text) {
  clearTimeout(thinkTimer);
  thinkTimer = setTimeout(onThinkTimeout, THINK_TIMEOUT_MS);   // no reply ever came: back to listening, never a dead orb
  let r = 'error';
  try { r = await window.agentOffice.chat.send(chatId, text, undefined, { voice: true }); } catch (e) { console.error(e); }
  if (r !== 'ok' && model.state === 'thinking') { clearTimeout(thinkTimer); dispatch({ type: 'error', reason: String(r) }); }
}

function speak(text) {
  clearTimeout(thinkTimer);
  const synth = window.speechSynthesis;
  if (!synth) { dispatch({ type: 'spoken' }); return; }
  const token = ++speechToken;
  const u = new SpeechSynthesisUtterance(text);
  const lang = detectLang(text, 'tr');
  const voice = pickVoice(synth.getVoices(), lang, conv.convVoice);
  if (voice) { u.voice = voice; u.lang = voice.lang; }
  u.rate = clampRate(conv.convRate);
  const done = () => { if (token === speechToken && model.state === 'speaking') afterSpeech(); };
  u.onend = done;
  u.onerror = done;
  synth.cancel();
  synth.speak(u);
}

function afterSpeech() {
  if (!conv.convAutoListen) { dispatch({ type: 'reset' }); return; }
  dispatch({ type: 'spoken' });
}

function onReply(m) {
  if (!m || m.chatId !== chatId || model.state !== 'thinking') return;
  if (m.error === true) { clearTimeout(thinkTimer); dispatch({ type: 'reply-error', autoListen: Boolean(conv.convAutoListen) }); return; }
  dispatch({ type: 'reply', text: String(m.say || m.text || '') });
}

function begin(id) {
  chatId = id;
  unsubscribe?.();
  unsubscribe = voiceApi()?.onReply?.(onReply) || null;
  dispatch({ type: 'toggle' });
}

function end() {
  clearTimeout(thinkTimer);
  dispatch({ type: 'reset' });
  unsubscribe?.();
  unsubscribe = null;
}

/** The chat view for `id` is going away (a tab switch or a closed chat): its conversation ends with it. */
export function endConversationFor(id) {
  if (model.state !== 'off' && chatId === String(id)) end();
}

window.addEventListener('beforeunload', () => { if (model.state !== 'off') end(); });

/** A click on the orb of `id`: start, barge in while speaking, or end. */
function tap(id) {
  if (model.state === 'off' || model.state === 'error') { begin(id); return; }
  if (chatId !== id) { end(); begin(id); return; }
  if (model.state === 'speaking') { dispatch({ type: 'tap-orb' }); return; }
  end();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (model.state !== 'off')) end();
});

/** The orb for a Studio chat composer; null without the voice bridge. Hidden until conversation mode is on. */
export function orbButton(id) {
  if (!voiceApi()) return null;
  const b = h('button', { class: 'voice-orb', type: 'button', 'data-chat': id, 'data-state': 'idle', hidden: true, onclick: () => tap(id) },
    h('span', { class: 'voice-orb-core', 'aria-hidden': 'true' }));
  orbs.add(b);
  paint();
  return b;
}

function applyConv(s) {
  if (!s || typeof s !== 'object') return;
  conv = {
    convEnabled: Boolean(s.convEnabled),
    convVoice: String(s.convVoice || ''),
    convRate: clampRate(s.convRate ?? 1),
    convAutoListen: s.convAutoListen !== false,
    convVoiceBargeIn: s.convVoiceBargeIn === true,
  };
  if (model.bargeIn !== conv.convVoiceBargeIn) model = { ...model, bargeIn: conv.convVoiceBargeIn };
  if (!conv.convEnabled && model.state !== 'off') end();
  paint();
}

export function refreshConversationSettings() {
  return voiceApi()?.settings().then(applyConv).catch(() => {});
}

/** Loads the conversation settings once at startup (renderer/app.js via voice.js initVoice). */
export function initConversation() {
  void refreshConversationSettings();
  onLang(() => paint());
  window.speechSynthesis?.addEventListener?.('voiceschanged', () => { for (const f of listeners) f(); });
}

/** @type {{ enabled: HTMLInputElement, voice: HTMLSelectElement, rate: HTMLInputElement, auto: HTMLInputElement, [k: string]: any } | null} */
let rows = null;

function save(p) { voiceApi()?.setSettings(p).then(applyConv).catch((e) => console.error(e)); }

function renderRows() {
  if (!rows) return;
  rows.enabledLabel.textContent = t('voice.conv.enabled');
  rows.enabled.checked = conv.convEnabled;
  rows.voiceLabel.textContent = t('voice.conv.voice');
  const opts = voiceOptions(window.speechSynthesis?.getVoices?.() || []);
  rows.voice.replaceChildren(h('option', { value: '' }, t('voice.conv.voiceAuto')),
    ...opts.map((o) => h('option', { value: o.value, selected: o.value === conv.convVoice }, o.label)));
  rows.voice.value = opts.some((o) => o.value === conv.convVoice) ? conv.convVoice : '';
  rows.rateLabel.textContent = t('voice.conv.rate');
  rows.rate.value = String(conv.convRate);
  rows.rate.setAttribute('aria-label', t('voice.conv.rate'));
  rows.rateValue.textContent = `${clampRate(rows.rate.value).toFixed(2)}x`;
  rows.autoLabel.textContent = t('voice.conv.autoListen');
  rows.auto.checked = conv.convAutoListen;
  rows.bargeLabel.textContent = t('voice.conv.bargeIn');
  rows.barge.checked = conv.convVoiceBargeIn;
}

/** The conversation rows (Settings → Voice); null without the voice bridge. */
export function conversationControls() {
  if (!voiceApi()) return null;
  if (!rows) {
    const enabledLabel = h('span', {});
    const enabled = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => save({ convEnabled: e.target.checked }) });
    const voiceLabel = h('span', {});
    const voice = h('select', { class: 'sb-acct sb-lang', onchange: (e) => save({ convVoice: e.target.value }) });
    const rateLabel = h('span', {});
    const rateValue = h('span', { class: 'dim voice-rate-value' });
    const rate = h('input', { type: 'range', class: 'voice-rate', min: '0.7', max: '1.5', step: '0.05',
      oninput: (e) => { rateValue.textContent = `${clampRate(e.target.value).toFixed(2)}x`; },
      onchange: (e) => save({ convRate: clampRate(e.target.value) }) });
    const autoLabel = h('span', {});
    const auto = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => save({ convAutoListen: e.target.checked }) });
    const bargeLabel = h('span', {});
    const barge = h('input', { type: 'checkbox', class: 'sb-check', onchange: (e) => save({ convVoiceBargeIn: e.target.checked }) });
    rows = {
      bargeLabel, barge,
      bargeRow: h('label', { class: 'sb-botcolor sb-langrow' }, bargeLabel, barge),
      enabledLabel, enabled, voiceLabel, voice, rateLabel, rate, rateValue, autoLabel, auto,
      enabledRow: h('label', { class: 'sb-botcolor sb-langrow' }, enabledLabel, enabled),
      voiceRow: h('div', { class: 'sb-botcolor sb-langrow' }, voiceLabel, voice),
      rateRow: h('div', { class: 'sb-botcolor sb-langrow' }, rateLabel, rate, rateValue),
      autoRow: h('label', { class: 'sb-botcolor sb-langrow' }, autoLabel, auto),
    };
    listeners.add(() => { if (rows.voice !== document.activeElement) renderRows(); });
  }
  void refreshConversationSettings();
  renderRows();
  return rows;
}

export function conversationRows() {
  const r = conversationControls();
  return r ? [r.enabledRow, r.voiceRow, r.rateRow, r.autoRow, r.bargeRow] : [];
}
