'use strict';
// Direct APNs mode: the Mac signs an ES256 provider token with the person's own .p8 key and talks to Apple over HTTP/2,
// without the relay. The key is read from an encrypted store on each use (never kept in state, never logged, never sent
// to the renderer). Every failure is reported as a result object, never thrown, and never carries the key or a token.

const crypto = require('crypto');
const http2 = require('node:http2');

const MIN_RESIGN_MS = 20 * 60 * 1000;   // Apple answers TooManyProviderTokenUpdates when a token is renewed more often than every 20 minutes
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

/** Safe-storage backends that do not protect anything (Linux without a keyring seals with a hardcoded password). */
const WEAK_BACKENDS = new Set(['basic_text', 'unknown']);
/** True when safeStorage really encrypts: available, and not the basic_text / unknown backend. Checked right before every save. */
function canSeal(safeStorage) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false;
    const backend = typeof safeStorage.getSelectedStorageBackend === 'function' ? safeStorage.getSelectedStorageBackend() : '';
    return !WEAK_BACKENDS.has(String(backend || ''));
  } catch { return false; }
}
/**
 * A safeStorage view for tokenStore that never lets the store fall back to a plaintext .txt file: it always reports "available", and
 * encryptString throws when the real backend is missing or weak (basic_text), so the save fails and nothing is written.
 */
function strictSafeStorage(safeStorage) {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (t) => { if (!canSeal(safeStorage)) throw new Error('no secure storage'); return safeStorage.encryptString(t); },
    decryptString: (b) => safeStorage.decryptString(b),
  };
}

/** Key ID / Team ID: trim and upper-case before validating (Apple shows them in capitals; a pasted lowercase value is the same id). */
const normalizeId = (v) => String(v == null ? '' : v).trim().toUpperCase();
/**
 * The direct-APNs settings in a prefs patch → { changes, invalid }. Empty clears; a malformed value is reported in invalid and not saved.
 * @param {any} patch @param {Record<string, any>} current
 */
function settingChanges(patch, current) {
  const changes = {};
  const invalid = [];
  const fields = [{ k: 'apnsKeyId', re: KEY_ID_RE, norm: normalizeId }, { k: 'apnsTeamId', re: TEAM_ID_RE, norm: normalizeId }, { k: 'apnsTopic', re: TOPIC_RE, norm: (v) => String(v).trim() }];
  for (const { k, re, norm } of fields) {
    const raw = patch ? patch[k] : undefined;
    if (typeof raw !== 'string') continue;
    const v = norm(raw);
    if (v !== '' && !re.test(v)) { invalid.push(k); continue; }
    if (v !== String((current && current[k]) || '')) changes[k] = v;
  }
  return { changes, invalid };
}

/** Read a picked key file: it must be a regular file (a FIFO named *.p8 would block), at most 4 KB. → text, or '' */
function readKeyFile(file, fsx = require('fs')) {
  let fd = -1;
  try {
    fd = fsx.openSync(file, fsx.constants.O_RDONLY | (fsx.constants.O_NONBLOCK || 0));
    const st = fsx.fstatSync(fd);
    if (!st.isFile() || st.size > 4096) return '';
    return fsx.readFileSync(fd, 'utf8');
  } catch { return ''; } finally { if (fd >= 0) { try { fsx.closeSync(fd); } catch { /* closed */ } } }
}

/**
 * The default transport: one HTTP/2 POST. → { status, body } (status 0 on a network error, timeout, GOAWAY or a closed stream).
 * The session is destroyed (not closed) when it finishes: close() waits for open streams and would leak a hung one.
 * @param {{ connect?: (authority: string) => any }} [deps]   a test seam (a fake client, or a connect with a private CA)
 */
function http2Request(host, headers, payload, timeoutMs = 8000, deps = {}) {
  return new Promise((resolve) => {
    let done = false;
    let client = null;
    const finish = (r) => { if (done) return; done = true; try { client && client.destroy(); } catch { /* closed */ } resolve(r); };
    const fail = () => finish({ status: 0, body: '' });
    try {
      client = deps.connect ? deps.connect(`https://${host}`) : http2.connect(`https://${host}`);
      client.on('error', fail);
      client.on('goaway', fail);
      client.on('close', fail);
      client.setTimeout(timeoutMs, fail);
      const req = client.request({ ':method': 'POST', ':path': headers[':path'], ...Object.fromEntries(Object.entries(headers).filter(([k]) => k[0] !== ':')) });
      let status = 0;
      let body = '';
      req.setEncoding('utf8');
      req.on('response', (h) => { status = Number(h[':status']) || 0; });
      req.on('data', (c) => { body += c; });
      req.on('end', () => finish({ status, body }));
      req.on('close', () => finish({ status, body }));
      req.on('error', fail);
      req.end(payload);
    } catch { fail(); }
  });
}

/**
 * @param {{ keyText: () => string, keyId: () => string, teamId: () => string, topic: () => string,
 *   keyPresent?: () => boolean, request?: (host: string, headers: Record<string,string>, payload: string) => Promise<{ status: number, body: string }>,
 *   now?: () => number, log?: (...a: any[]) => void }} o   keyText returns the .p8 PEM ('' when none is set)
 */
function createApnsDirect(o) {
  const request = o.request || http2Request;
  const now = o.now || Date.now;
  const log = o.log || (() => {});
  let cache = null;   // { id, jwt, at }

  const settings = () => ({ keyId: String(o.keyId() || '').trim(), teamId: String(o.teamId() || '').trim(), topic: String(o.topic() || '').trim() || DEFAULT_TOPIC });
  let lastPresent = false;   // the last known "a key is stored": a failed read keeps it, so a decrypt hiccup never flips the mode
  /** Direct mode is on when a key is stored and both ids are well formed. A key that is stored but cannot be read keeps the mode on (send then fails; it never falls to the relay). */
  function configured() {
    const s = settings();
    if (!KEY_ID_RE.test(s.keyId) || !TEAM_ID_RE.test(s.teamId) || !TOPIC_RE.test(s.topic)) return false;
    try { lastPresent = Boolean(o.keyPresent ? o.keyPresent() : o.keyText()); } catch { /* keep the last known state */ }
    return lastPresent;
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
    // only an expired token is renewed (and not more often than Apple allows); a wrong key or team keeps the cache, so a bad setup cannot hammer Apple
    if (res.status === 403 && reason === 'ExpiredProviderToken' && cache && now() - cache.at >= MIN_RESIGN_MS) reset();
    log('push: direct send refused', res.status, reason);   // never the token, the key or the body
    return { ok: false, status: res.status, drop };
  }

  return { send, configured, reset };
}

module.exports = { createApnsDirect, http2Request, canSeal, strictSafeStorage, normalizeId, settingChanges, readKeyFile, MIN_RESIGN_MS, parseP8, encodeKey, decodeKey, signJwt, DEFAULT_TOPIC, HOSTS, KEY_ID_RE, TEAM_ID_RE, TOPIC_RE, JWT_TTL_MS };
