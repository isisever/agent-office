'use strict';
// Phone push (APNs through a relay the user deploys). The phone hands its device token to this app over the link
// (push-token); the app registers it with the relay and keeps {pushId, pushSecret} per phone, encrypted like other
// secrets (a token store). When a project newly waits for the person, a phone that is not connected-and-foreground
// gets a content-free notification through the relay. Every failure is silent: logged without secrets, never thrown.

const crypto = require('crypto');

const COALESCE_MS = 60000;
const TIMEOUT_MS = 8000;
const TOKEN_RE = /^[0-9a-fA-F]{32,200}$/;
const ID_RE = /^[\w-]{1,128}$/;
const SECRET_RE = /^[\w.~+/=-]{8,512}$/;

/** The stored text for one phone: "<pushId>|<pushSecret>|<1|0>|<tokenHash>" (a token store refuses JSON, so no JSON).
 *  tokenHash = sha256 of env + token, so an unchanged token is not registered again; older entries have none. */
function encodeReg(r) {
  if (r.direct) return `d|${r.env}|${r.token}|${r.pushEnabled === false ? 0 : 1}`;   // direct APNs mode: the device token itself, no relay credentials
  return `${r.pushId}|${r.pushSecret}|${r.pushEnabled === false ? 0 : 1}${r.tokenHash ? `|${r.tokenHash}` : ''}`;
}
function decodeReg(text) {
  if (String(text || '').startsWith('d|')) {
    const [, env, token, flag] = String(text).split('|');
    return (env === 'sandbox' || env === 'production') && TOKEN_RE.test(token || '') ? { direct: true, env, token, pushEnabled: flag !== '0' } : null;
  }
  const [pushId, pushSecret, flag, hash] = String(text || '').split('|');
  return ID_RE.test(pushId || '') && SECRET_RE.test(pushSecret || '') ? { pushId, pushSecret, pushEnabled: flag !== '0', tokenHash: /^[0-9a-f]{64}$/.test(hash || '') ? hash : '' } : null;
}
const hashToken = (token, env) => crypto.createHash('sha256').update(`${env}\n${String(token).toLowerCase()}`).digest('hex');

/** A relay URL setting → a base URL without a trailing slash, or '' (feature off) when empty, not https, or http to anything but localhost. */
function normalizeRelayUrl(s) {
  const v = String(s || '').trim().replace(/\/+$/, '');
  if (!v) return '';
  try {
    const u = new URL(v);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? v : '';
  } catch { return ''; }
}

/**
 * @param {{ relayUrl: () => string, body: (project: string) => string, store: { load: (id: string) => string, save: (id: string, text: string) => any, remove: (id: string) => any, ids?: () => string[] },
 *   fetch?: typeof fetch, now?: () => number, log?: (...a: any[]) => void, timeoutMs?: number, isConnected?: (pub: string) => boolean,
 *   direct?: { configured: () => boolean, send: (m: { token: string, env: string, title: string, body: string, threadId: string, projectId: string }) => Promise<{ ok: boolean, status: number, drop: boolean }> } }} o
 * With `direct` configured (the person's own APNs key) pushes go straight to Apple and the relay is not used.
 */
function createPhonePush(o) {
  const doFetch = o.fetch || ((url, init) => fetch(url, init));
  const now = o.now || Date.now;
  const log = o.log || (() => {});
  const timeoutMs = o.timeoutMs || TIMEOUT_MS;
  const isConnected = o.isConnected || (() => false);
  const states = new Map();      // pub → 'foreground' | 'background' (only while the link is up)
  const lastSent = new Map();    // "<pub>\n<project>" → time of the last push
  const base = () => normalizeRelayUrl(o.relayUrl());
  const isDirect = () => Boolean(o.direct && o.direct.configured());
  const reg = (pub) => decodeReg(o.store.load(pub));

  async function call(method, url, body, secret) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await doFetch(url, { method, signal: ctl.signal, headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify(body) });
      let json = null;
      try { json = await res.json(); } catch { /* no body */ }
      return { ok: Boolean(res.ok), status: res.status, json };
    } catch (e) {
      log('push: relay call failed', method, e && e.name === 'AbortError' ? 'timeout' : 'network');   // never the url, secret or body
      return { ok: false, status: 0, json: null };
    } finally { clearTimeout(timer); }
  }

  async function unregister(pub) {
    const r = reg(pub);
    try { o.store.remove(pub); } catch { /* nothing stored */ }
    const url = base();
    if (r && !r.direct && url) await call('DELETE', `${url}/v1/register`, { pushId: r.pushId }, r.pushSecret);
    return Boolean(r);
  }

  /** push-token from a phone: registers it with the relay (a new registration replaces the old). → registered */
  const chains = new Map();   // pub → the last queued registration (one at a time per phone)
  function onToken(pub, m) {
    const next = (chains.get(pub) || Promise.resolve()).then(() => registerToken(pub, m), () => registerToken(pub, m));
    const tail = next.catch(() => {});
    chains.set(pub, tail);
    tail.then(() => { if (chains.get(pub) === tail) chains.delete(pub); });
    return next;
  }
  async function registerToken(pub, m) {
    const direct = isDirect();
    const url = base();
    if (!url && !direct) return false;
    if (!m || !TOKEN_RE.test(String(m.token || '')) || (m.env !== 'sandbox' && m.env !== 'production')) return false;
    const old = reg(pub);
    if (direct) {   // no registration call: keep the token and env, encrypted like the relay credentials
      try { o.store.save(pub, encodeReg({ direct: true, token: String(m.token).toLowerCase(), env: m.env, pushEnabled: old ? old.pushEnabled : true })); } catch { log('push: store failed'); return false; }
      if (old && !old.direct && url) await call('DELETE', `${url}/v1/register`, { pushId: old.pushId }, old.pushSecret);   // leaving relay mode: drop the old relay entry
      return true;
    }
    const tokenHash = hashToken(m.token, m.env);
    if (old && !old.direct && old.tokenHash === tokenHash) return true;   // the same token and env are already registered
    const res = await call('POST', `${url}/v1/register`, { deviceToken: m.token, env: m.env }, '');
    const j = res.json;
    if (!res.ok || !j || !ID_RE.test(String(j.pushId || '')) || !SECRET_RE.test(String(j.pushSecret || ''))) { log('push: register refused', res.status); return false; }
    try { o.store.save(pub, encodeReg({ pushId: j.pushId, pushSecret: j.pushSecret, pushEnabled: old ? old.pushEnabled : true, tokenHash })); } catch { log('push: store failed'); return false; }
    if (old && !old.direct && old.pushId !== j.pushId) await call('DELETE', `${url}/v1/register`, { pushId: old.pushId }, old.pushSecret);
    return true;
  }

  const onOff = (pub) => unregister(pub);
  const onUnpair = (pub) => { states.delete(pub); for (const k of [...lastSent.keys()]) if (k.startsWith(`${pub}\n`)) lastSent.delete(k); return unregister(pub); };
  function onState(pub, m) { if (m && (m.state === 'foreground' || m.state === 'background')) states.set(pub, m.state); }
  const onDisconnect = (pub) => { states.delete(pub); };   // a dropped link counts as background

  function setEnabled(pub, on) {
    const r = reg(pub);
    if (!r) return false;
    try { o.store.save(pub, encodeReg({ ...r, pushEnabled: on === true })); return true; } catch { return false; }
  }
  const registered = (pub) => Boolean(reg(pub));
  const enabled = (pub) => { const r = reg(pub); return Boolean(r && r.pushEnabled); };
  const reachable = (pub) => isConnected(pub) && states.get(pub) === 'foreground';

  /** A project newly waits for the person: sends to each enabled phone that is not connected-and-foreground. → pushes sent */
  async function notifyWait(project, pubs) {
    const direct = isDirect();
    const url = base();
    if ((!url && !direct) || !project || !project.id) return 0;
    const jobs = [];
    for (const pub of pubs || (o.store.ids ? o.store.ids() : [])) {
      const r = reg(pub);
      if (!r || !r.pushEnabled || reachable(pub) || Boolean(r.direct) !== direct) continue;   // a registration made in the other mode waits for the phone's next push-token
      const key = `${pub}\n${project.id}`;
      const at = lastSent.get(key);
      if (at !== undefined && now() - at < COALESCE_MS) continue;
      lastSent.set(key, now());
      if (direct) {
        jobs.push(Promise.resolve(o.direct.send({ token: r.token, env: r.env, title: 'Agent Office', body: o.body(String(project.name || '')), threadId: String(project.id), projectId: String(project.id) }))
          .then((res) => { if (res.drop) { try { o.store.remove(pub); } catch { /* gone */ } } return Boolean(res.ok); }, () => false));   // 410 / BadDeviceToken / Unregistered drop the registration; other codes are skipped
        continue;
      }
      jobs.push(call('POST', `${url}/v1/notify`, { pushId: r.pushId, title: 'Agent Office', body: o.body(String(project.name || '')), threadId: String(project.id), data: { projectId: String(project.id) } }, r.pushSecret)
        .then((res) => { if (!res.ok) log('push: notify refused', res.status);   // 400/413/429/502: skipped, no retry; 401 (unknown id or wrong secret) and 410 (device gone) drop the registration, the phone's next push-token registers again
           if (res.status === 401 || res.status === 410) { try { o.store.remove(pub); } catch { /* gone */ } } return res.ok; }));
    }
    return (await Promise.all(jobs)).filter(Boolean).length;
  }

  /** One link message from a phone: push-token | push-off | app-state. */
  function handle(pub, m) {
    if (!m || typeof m !== 'object') return Promise.resolve(false);
    if (m.t === 'push-token') return onToken(pub, m);
    if (m.t === 'push-off') return onOff(pub);
    if (m.t === 'app-state') { onState(pub, m); return Promise.resolve(true); }
    return Promise.resolve(false);
  }

  return { handle, onToken, onOff, onUnpair, onState, onDisconnect, setEnabled, registered, enabled, notifyWait };
}

module.exports = { createPhonePush, normalizeRelayUrl, encodeReg, decodeReg, COALESCE_MS };
