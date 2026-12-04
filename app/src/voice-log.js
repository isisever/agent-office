'use strict';
// Voice debug log: one JSON line per step of a phone voice turn, in userData/link/voice-debug.log (0600, rotated to
// .1 past maxBytes). Steps: received (ctl-send with the voice flag), gated (waits for the tab), typed, turn (registered
// in the turn queue), refused, dropped, settled (ok or error with a reason), ctl-voice (live, via or buffered), repeat.
// Message text is never written, only its length. A logging failure never breaks the voice path.
const fs = require('fs');
const path = require('path');

/**
 * @param {{ file: string | (() => string), now?: () => Date, maxBytes?: number, fsImpl?: any }} o
 */
function createVoiceLog({ file, now = () => new Date(), maxBytes = 512 * 1024, fsImpl = fs }) {
  const lastGate = new Map();   // key -> the last 'gated' line: the queue retries every tick, one line per wait is enough
  function line(step, fields = {}) {
    const key = String(fields.key || '');
    if (step === 'gated') {
      const sig = JSON.stringify(fields);
      if (lastGate.get(key) === sig) return null;
      lastGate.set(key, sig);
    } else if (key) lastGate.delete(key);
    const entry = { at: now().toISOString(), step, ...fields };
    try {
      const f = typeof file === 'function' ? file() : file;
      if (!f) return entry;
      fsImpl.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      try { if (fsImpl.statSync(f).size > maxBytes) fsImpl.renameSync(f, `${f}.1`); } catch { /* no file yet */ }
      fsImpl.appendFileSync(f, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (e) { console.error('voice log:', /** @type {any} */ (e)?.message); }
    return entry;
  }
  /**
   * Wrap a phone's ctl-voice sender: the phone gets exactly one terminal ctl-voice per voice turn (the reply or an empty
   * one), and each is logged with how it left (the sender returns 'live', 'via' or 'buffered'). A second settle is logged
   * and swallowed: it would make the phone speak a stale reply over the next turn.
   * @param {Function} sink
   * @param {object} ctx
   */
  function guardSink(sink, ctx = {}) {
    if (typeof sink !== 'function') return sink;
    let done = false;
    return (p) => {
      if (done) { line('repeat', { ...ctx, empty: !p?.say }); return undefined; }
      done = true;
      let route = 'unknown';
      try { route = sink(p) || 'sent'; } catch (e) { route = `throw:${/** @type {any} */ (e)?.message}`; }
      line('ctl-voice', { ...ctx, empty: !p?.say, sayLen: String(p?.say || '').length, textLen: String(p?.text || '').length, route });
      return route;
    };
  }
  return { line, guardSink };
}

/**
 * The voice part of a phone's ctl-op event for the app's ctlOp: { voice: true, voiceSay } (the sender guarded and
 * logged) for a voice send, else {}. Logs 'received' for a voice send.
 * @param {{ voice?: boolean, voiceSay?: Function, vturn?: string, project?: string, sid?: string, text?: string }} ev
 * @param {{ line: Function, guardSink: Function } | null} vlog
 */
function ctlOpVoiceArgs(ev, vlog) {
  if (!ev) return {};
  if (ev.voice !== true || typeof ev.voiceSay !== 'function') {   // a send without the voice flag is logged too: no log at all must mean no send reached the app
    vlog?.line('received', { project: ev.project, voice: false, textLen: String(ev.text || '').length, ...(ev.voice === true ? { noSink: true } : {}) });
    return {};
  }
  const ctx = { project: ev.project, ...(ev.sid ? { sid: ev.sid } : {}), ...(ev.vturn ? { turn: ev.vturn } : {}) };
  vlog?.line('received', { ...ctx, textLen: String(ev.text || '').length });
  return { voice: true, voiceSay: vlog ? vlog.guardSink(ev.voiceSay, ctx) : ev.voiceSay };
}

/**
 * Run a phone's ctl op and make sure a voice send that ends in a refusal (any result but 'ok' or 'queued', or a throw)
 * still settles its turn: refuse(sink, reason) once, unless the op already settled it through the sink it was given.
 * 'ok' and 'queued' leave the turn to its reply (the turn queue or the ctl queue holds the sink).
 * @param {any} ev the ctl op arguments ({ voice, voiceSay, ... })
 * @param {(ev: any) => any} run
 * @param {(sink: Function, why: string) => void} refuse
 */
function withVoiceSettle(ev, run, refuse) {
  if (!ev || ev.voice !== true || typeof ev.voiceSay !== 'function') return run(ev);
  let settled = false;
  const voiceSay = (p) => { settled = true; return ev.voiceSay(p); };
  const fin = (r) => { if (!settled && r !== 'ok' && r !== 'queued') { settled = true; refuse(ev.voiceSay, String(r || 'failed')); } return r; };
  let r;
  try { r = run({ ...ev, voiceSay }); } catch (e) { fin('error'); throw e; }
  if (r && typeof r.then === 'function') return r.then(fin, (e) => { fin('error'); throw e; });
  return fin(r);
}

module.exports = { createVoiceLog, ctlOpVoiceArgs, withVoiceSettle };
