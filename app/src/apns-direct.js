'use strict';
// Direct APNs mode: the Mac signs an ES256 provider token with the person's own .p8 key and talks to Apple over HTTP/2,
// without the relay. The key is read from an encrypted store on each use (never kept in state, never logged, never sent
// to the renderer). Every failure is reported as a result object, never thrown, and never carries the key or a token.

const crypto = require('crypto');
const http2 = require('node:http2');

const JWT_TTL_MS = 50 * 60 * 1000;   // Apple accepts a provider token for up to 60 minutes
const HOSTS = { sandbox: 'api.sandbox.push.apple.com', production: 'api.push.apple.com' };
const DEFAULT_TOPIC = 'com.savasisisever.agentoffice.remote';
const KEY_ID_RE = /^[A-Z0-9]{10}$/;
const TEAM_ID_RE = /^[A-Z0-9]{10}$/;
const TOPIC_RE = /^[A-Za-z0-9.-]{3,200}$/;

const b64url = (b) => Buffer.from(b).toString('base64url');

/** A .p8 text → a P-256 private KeyObject, or null when it is not an EC P-256 PKCS8 key. */
function parseP8(text) {
  try {
    const key = crypto.createPrivateKey(String(text || ''));
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch { return null; }
}
/** The key text is stored as one base64 line (the token store takes one line only). */
const encodeKey = (pem) => Buffer.from(String(pem), 'utf8').toString('base64');
const decodeKey = (line) => { try { return Buffer.from(String(line || ''), 'base64').toString('utf8'); } catch { return ''; } };

/** The provider JWT: header {alg:'ES256',kid}, claims {iss:teamId, iat}, raw r||s signature. */
function signJwt(key, keyId, teamId, nowMs) {
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const claims = b64url(JSON.stringify({ iss: teamId, iat: Math.floor(nowMs / 1000) }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${claims}.${b64url(sig)}`;
}

/** The default transport: one HTTP/2 POST. → { status, body } (status 0 on a network error or timeout). */
function http2Request(host, headers, payload, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    let client = null;
    const finish = (r) => { if (done) return; done = true; try { client && client.close(); } catch { /* closed */ } resolve(r); };
    try {
      client = http2.connect(`https://${host}`);
      client.on('error', () => finish({ status: 0, body: '' }));
      client.setTimeout(timeoutMs, () => finish({ status: 0, body: '' }));
      const req = client.request({ ':method': 'POST', ':path': headers[':path'], ...Object.fromEntries(Object.entries(headers).filter(([k]) => k[0] !== ':')) });
      let status = 0;
      let body = '';
      req.setEncoding('utf8');
      req.on('response', (h) => { status = Number(h[':status']) || 0; });
      req.on('data', (c) => { body += c; });
      req.on('end', () => finish({ status, body }));
      req.on('error', () => finish({ status: 0, body: '' }));
      req.end(payload);
    } catch { finish({ status: 0, body: '' }); }
  });
}

/**
 * @param {{ keyText: () => string, keyId: () => string, teamId: () => string, topic: () => string,
 *   request?: (host: string, headers: Record<string,string>, payload: string) => Promise<{ status: number, body: string }>,
 *   now?: () => number, log?: (...a: any[]) => void }} o   keyText returns the .p8 PEM ('' when none is set)
 */
function createApnsDirect(o) {
  const request = o.request || http2Request;
  const now = o.now || Date.now;
  const log = o.log || (() => {});
  let cache = null;   // { id, jwt, at }

  const settings = () => ({ keyId: String(o.keyId() || '').trim(), teamId: String(o.teamId() || '').trim(), topic: String(o.topic() || '').trim() || DEFAULT_TOPIC });
  /** Direct mode is on when a key is stored and both ids are well formed. */
  function configured() {
    const s = settings();
    if (!KEY_ID_RE.test(s.keyId) || !TEAM_ID_RE.test(s.teamId) || !TOPIC_RE.test(s.topic)) return false;
    try { return Boolean(o.keyText()); } catch { return false; }
  }
  function jwt() {
    const s = settings();
    const id = `${s.keyId}\n${s.teamId}`;
    if (cache && cache.id === id && now() - cache.at < JWT_TTL_MS) return cache.jwt;
    const key = parseP8(o.keyText());
    if (!key) return null;
    const token = signJwt(key, s.keyId, s.teamId, now());
    cache = { id, jwt: token, at: now() };
    return token;
  }
  const reset = () => { cache = null; };

  /**
   * One alert push, the same payload the relay builds. → { ok, status, drop }
   * drop = Apple says the device token is dead (410, or BadDeviceToken / Unregistered): the registration should go.
   */
  async function send(m) {
    if (!configured()) return { ok: false, status: 0, drop: false };
    const host = HOSTS[m.env];
    if (!host || !/^[0-9a-fA-F]{32,200}$/.test(String(m.token || ''))) return { ok: false, status: 0, drop: false };
    let token;
    try { token = jwt(); } catch { token = null; }
    if (!token) { log('push: direct key unreadable'); return { ok: false, status: 0, drop: false }; }
    const aps = { alert: { title: m.title, body: m.body }, sound: 'default' };
    if (m.threadId) aps['thread-id'] = m.threadId;
    const payload = { aps };
    if (m.projectId) payload.projectId = m.projectId;
    const res = await request(host, {
      ':path': `/3/device/${String(m.token).toLowerCase()}`,
      authorization: `bearer ${token}`, 'apns-topic': settings().topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'content-type': 'application/json',
    }, JSON.stringify(payload));
    if (res.status === 200) return { ok: true, status: 200, drop: false };
    let reason = '';
    try { reason = String(JSON.parse(res.body || '{}').reason || ''); } catch { /* no body */ }
    const drop = res.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered';
    if (res.status === 403) reset();   // an expired or rejected provider token: sign a fresh one next time
    log('push: direct send refused', res.status, reason);   // never the token, the key or the body
    return { ok: false, status: res.status, drop };
  }

  return { send, configured, reset };
}

module.exports = { createApnsDirect, parseP8, encodeKey, decodeKey, signJwt, DEFAULT_TOPIC, HOSTS, KEY_ID_RE, TEAM_ID_RE, TOPIC_RE, JWT_TTL_MS };
