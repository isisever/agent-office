// Voice conversation state machine (pure; tested with node --test app/test/voice-state.test.cjs).
// Optional barge-in (bargeIn: true): the microphone stays open while the reply is spoken and sustained speech stops it.
// States: off, listening, thinking, speaking, error. Half-duplex: the microphone is closed while the reply is spoken and
// for GATE_MS after it; a transcript that is the reply echoing back into the microphone is dropped.


const GATE_MS = 400;

const norm = (s) => String(s ?? '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

// Short answers that must never be dropped as an echo: the person's confirmation or command words.
const KEEP_WORDS = new Set(['evet', 'yes', 'tamam', 'ok', 'okay', 'başla', 'basla', 'hayır', 'hayir', 'no', 'dur', 'stop', 'olur', 'yap', 'iptal', 'cancel']);

/** True when `heard` is (part of) what was last spoken: a whole-word phrase of it, or most of its words are. */
function isEcho(heard, spoken) {
  const h = norm(heard), s = norm(spoken);
  if (!h || !s) return false;
  const hw = h.split(' '), sw = s.split(' ');
  if (hw.some((w) => KEEP_WORDS.has(w)) && hw.length < 4) return false;
  const padded = ` ${s} `;
  const covers = hw.length / sw.length >= 0.6;
  if (hw.length < 3 && !covers) return false;   // a one or two word answer is the person, not the speaker
  if (padded.includes(` ${h} `) || ` ${h} `.includes(padded)) return true;
  const set = new Set(sw);
  return hw.filter((w) => set.has(w)).length / hw.length >= 0.7;
}

/** @returns {{ state: string, spoken: string, gateUntil: number, error: string, bargeIn: boolean }} */
const initial = (opts = {}) => ({ state: 'off', spoken: '', gateUntil: 0, error: '', bargeIn: opts.bargeIn === true });

/** True when the microphone may be open (listening and past the gate). */
const micOpen = (m, now) => m.state === 'listening' && now >= m.gateUntil;

/**
 * One event → { model, effects }. Events: toggle, tap-orb (same as toggle, but while speaking it is a barge-in),
 * transcript {text, now}, reply {text, now}, spoken {now}, error {reason}, reset.
 * Effects: { type: 'listen' | 'stop-listen' | 'send' (text) | 'speak' (text) | 'stop-speech' | 'drop' (text) }.
 */
function step(m, ev) {
  const to = (patch, effects = []) => ({ model: { ...m, ...patch }, effects });
  switch (ev.type) {
    case 'toggle':
      if (m.state === 'off' || m.state === 'error') return to({ state: 'listening', error: '', gateUntil: 0 }, [{ type: 'listen' }]);
      return to({ state: 'off', error: '' }, [{ type: 'stop-listen' }, { type: 'stop-speech' }]);
    case 'config':
      return to({ bargeIn: ev.bargeIn === true });
    case 'barge':
      // talk-over: the mic is already open (it stayed open during speech), so only the speech stops
      if (m.state !== 'speaking' || !m.bargeIn) return to({}, []);
      return to({ state: 'listening', gateUntil: 0 }, [{ type: 'stop-speech' }]);
    case 'tap-orb':
      if (m.state === 'speaking') return to({ state: 'listening', gateUntil: 0 }, [{ type: 'stop-speech' }, { type: 'listen' }]);
      return step(m, { type: 'toggle' });
    case 'transcript': {
      if (m.state !== 'listening') return to({}, [{ type: 'drop', text: ev.text, why: 'not-listening' }]);
      if (ev.now < m.gateUntil) return to({}, [{ type: 'drop', text: ev.text, why: 'gate' }]);
      if (!norm(ev.text)) return to({}, []);
      if (m.spoken && isEcho(ev.text, m.spoken)) return to({}, [{ type: 'drop', text: ev.text, why: 'echo' }]);
      return to({ state: 'thinking' }, [{ type: 'stop-listen' }, { type: 'send', text: String(ev.text).trim() }]);
    }
    case 'reply':
      if (m.state !== 'thinking') return to({}, []);
      if (!norm(ev.text)) return to({ state: 'listening', gateUntil: 0 }, [{ type: 'listen' }]);
      return to({ state: 'speaking', spoken: String(ev.text), gateUntil: Number.MAX_SAFE_INTEGER },
        m.bargeIn ? [{ type: 'speak', text: String(ev.text) }, { type: 'listen' }] : [{ type: 'speak', text: String(ev.text) }]);
    case 'reply-error':   // the turn ended with no reply to speak (error, Stop, process exit): nothing is spoken
      if (m.state !== 'thinking') return to({}, []);
      return ev.autoListen ? to({ state: 'listening', gateUntil: 0 }, [{ type: 'listen' }]) : to({ state: 'off', error: '' }, [{ type: 'stop-listen' }, { type: 'stop-speech' }]);
    case 'spoken':
      if (m.state !== 'speaking') return to({}, []);
      return to({ state: 'listening', gateUntil: ev.now + GATE_MS }, [{ type: 'listen' }]);
    case 'error':
      if (m.state === 'off') return to({}, []);
      return to({ state: 'error', error: String(ev.reason || 'error') }, [{ type: 'stop-listen' }, { type: 'stop-speech' }]);
    case 'reset':
      return to({ state: 'off', error: '' }, [{ type: 'stop-listen' }, { type: 'stop-speech' }]);
    default:
      return to({}, []);
  }
}

export { GATE_MS, initial, step, micOpen, isEcho, norm };
