// Agent Office APNs push relay (Cloudflare Worker, ES module, no dependencies).
// Routes: POST /v1/register, DELETE /v1/register, POST /v1/notify.
// Never log tokens, secrets, or request bodies.

const MAX_BODY_BYTES = 4096;
const RATE_LIMIT_PER_MIN = 30;
const REGISTER_LIMIT_PER_MIN = 20;
const RECORD_TTL_S = 60 * 24 * 3600;   // a device record expires after 60 days without a register or a delivered notify
const JWT_TTL_MS = 50 * 60 * 1000;
const TOKEN_RE = /^[0-9a-fA-F]{32,200}$/;
const PUSHID_RE = /^[0-9a-f]{32}$/;
const MAX_TITLE = 100;
const MAX_BODY = 300;
const MAX_ID = 128;

const enc = new TextEncoder();
let jwtCache = null; // { key, jwt, at }

export function __resetJwtCache() {
  jwtCache = null;
}

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64url(bytes) {
  let s = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// Constant-time comparison of two equal-length hex strings.
function timingSafeEqualStr(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return { error: json(413, { error: 'too-large' }) };
  const text = await request.text();
  if (enc.encode(text).length > MAX_BODY_BYTES) return { error: json(413, { error: 'too-large' }) };
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('shape');
    return { value: v };
  } catch {
    return { error: json(400, { error: 'bad-json' }) };
  }
}

// Fixed-window counter in KV. Returns true when the call is allowed.
async function allow(kv, name, limit) {
  const key = `rl:${name}:${Math.floor(Date.now() / 60000)}`;
  const n = Number((await kv.get(key)) || 0);
  if (n >= limit) return false;
  // KV allows about one write per second per key: a failed counter write must not lose the push (fail open)
  try { await kv.put(key, String(n + 1), { expirationTtl: 120 }); } catch { /* allow */ }
  return true;
}

async function authenticate(request, kv, pushId) {
  const m = /^Bearer (.{1,200})$/.exec(request.headers.get('authorization') || '');
  if (typeof pushId !== 'string' || !PUSHID_RE.test(pushId)) return null;
  const raw = await kv.get(`dev:${pushId}`);
  const entry = raw ? JSON.parse(raw) : null;
  // Always hash and compare so unknown ids and bad secrets look the same.
  const given = await sha256Hex(m ? m[1] : '');
  const stored = entry ? entry.secretHash : '0'.repeat(64);
  const ok = timingSafeEqualStr(given, stored);
  return entry && m && ok ? entry : null;
}

async function handleRegister(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!(await allow(env.PUSH_KV, `reg:${await sha256Hex(ip)}`, REGISTER_LIMIT_PER_MIN))) {
    return json(429, { error: 'rate-limited' });
  }
  const { value, error } = await readJson(request);
  if (error) return error;
  if (typeof value.deviceToken !== 'string' || !TOKEN_RE.test(value.deviceToken)) {
    return json(400, { error: 'bad-device-token' });
  }
  if (value.env !== 'sandbox' && value.env !== 'production') {
    return json(400, { error: 'bad-env' });
  }
  const pushId = randomHex(16);
  const pushSecret = randomHex(32);
  const entry = {
    token: value.deviceToken.toLowerCase(),
    env: value.env,
    secretHash: await sha256Hex(pushSecret),
    createdAt: Date.now(),
  };
  await env.PUSH_KV.put(`dev:${pushId}`, JSON.stringify(entry), { expirationTtl: RECORD_TTL_S });
  return json(200, { pushId, pushSecret });
}

async function handleDelete(request, env) {
  const { value, error } = await readJson(request);
  if (error) return error;
  const entry = await authenticate(request, env.PUSH_KV, value.pushId);
  if (!entry) return json(401, { error: 'unauthorized' });
  await env.PUSH_KV.delete(`dev:${value.pushId}`);
  return json(200, { ok: true });
}

function pemToDer(pem) {
  const b64 = String(pem)
    .replace(/\\n/g, '\n')
    .replace(/-----[A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getJwt(env) {
  const cacheKey = `${env.APNS_KEY_ID}:${env.APNS_TEAM_ID}`;
  const now = Date.now();
  if (jwtCache && jwtCache.key === cacheKey && now - jwtCache.at < JWT_TTL_MS) return jwtCache.jwt;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(env.APNS_KEY_P8),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const header = b64url(enc.encode(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID })));
  const claims = b64url(enc.encode(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(now / 1000) })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`));
  const jwt = `${header}.${claims}.${b64url(sig)}`;
  jwtCache = { key: cacheKey, jwt, at: now };
  return jwt;
}

function cleanString(v, max) {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
}

async function handleNotify(request, env) {
  const { value, error } = await readJson(request);
  if (error) return error;
  const entry = await authenticate(request, env.PUSH_KV, value.pushId);
  if (!entry) return json(401, { error: 'unauthorized' });

  const title = cleanString(value.title, MAX_TITLE);
  const body = cleanString(value.body, MAX_BODY);
  const threadId = value.threadId == null ? null : cleanString(value.threadId, MAX_ID);
  const data = value.data == null ? {} : value.data;
  if (!title || !body || (value.threadId != null && !threadId)) return json(400, { error: 'bad-fields' });
  if (typeof data !== 'object' || Array.isArray(data)) return json(400, { error: 'bad-fields' });
  const projectId = data.projectId == null ? null : cleanString(data.projectId, MAX_ID);
  if (data.projectId != null && !projectId) return json(400, { error: 'bad-fields' });

  if (!(await allow(env.PUSH_KV, `n:${value.pushId}`, RATE_LIMIT_PER_MIN))) {
    return json(429, { error: 'rate-limited' });
  }

  const aps = { alert: { title, body }, sound: 'default' };
  if (threadId) aps['thread-id'] = threadId;
  const payload = { aps };
  if (projectId) payload.projectId = projectId;

  let res;
  try {
    const jwt = await getJwt(env);
    const host = entry.env === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
    res = await fetch(`https://${host}/3/device/${entry.token}`, {
      method: 'POST',
      headers: {
        authorization: `bearer ${jwt}`,
        'apns-topic': env.APNS_TOPIC,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return json(502, { error: 'apns-unreachable' });
  }
  if (res.ok) {
    // renew the record's lifetime; a failed renewal must not fail the delivered push
    try { await env.PUSH_KV.put(`dev:${value.pushId}`, JSON.stringify(entry), { expirationTtl: RECORD_TTL_S }); } catch { /* keep the old expiry */ }
    return json(200, { ok: true });
  }

  let reason = '';
  try {
    reason = String((await res.json()).reason || '');
  } catch {
    // ignore unparsable APNs error bodies
  }
  if (res.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
    await env.PUSH_KV.delete(`dev:${value.pushId}`);
    return json(410, { error: 'device-gone' });
  }
  if (res.status === 403) jwtCache = null; // force a fresh JWT next time
  return json(502, { error: 'apns-rejected', status: res.status, reason });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/v1/register' && request.method === 'POST') return await handleRegister(request, env);
      if (pathname === '/v1/register' && request.method === 'DELETE') return await handleDelete(request, env);
      if (pathname === '/v1/notify' && request.method === 'POST') return await handleNotify(request, env);
      if (pathname === '/v1/register' || pathname === '/v1/notify') return json(405, { error: 'method-not-allowed' });
      return json(404, { error: 'not-found' });
    } catch {
      return json(500, { error: 'internal' });
    }
  },
};
