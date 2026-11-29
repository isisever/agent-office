'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const A = require('../src/apns-direct.js');
const { createPhonePush } = require('../src/phone-push.js');

const TOKEN = 'ab'.repeat(32);
const KEY_ID = 'ABC123DEFG';
const TEAM_ID = 'TEAM123456';
// A throwaway key generated at test time; no real key is ever in the repo.
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

function direct(over = {}) {
  const reqs = [];
  const logs = [];
  let t = 1700000000000;
  const d = A.createApnsDirect({
    keyText: () => (over.noKey ? '' : PEM), keyId: () => KEY_ID, teamId: () => TEAM_ID, topic: () => over.topic || '',
    now: () => t, log: (...a) => logs.push(a.join(' ')),
    request: async (host, headers, payload) => { reqs.push({ host, headers, payload }); return over.res || { status: 200, body: '' }; },
  });
  return { d, reqs, logs, tick: (ms) => { t += ms; } };
}
const msg = (env = 'sandbox') => ({ token: TOKEN, env, title: 'Agent Office', body: 'P is waiting for you', threadId: 'p1', projectId: 'p1' });

test('JWT header, claims and a verifiable ES256 signature', async () => {
  const s = direct();
  await s.d.send(msg());
  const jwt = s.reqs[0].headers.authorization.replace(/^bearer /, '');
  const [h, c, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: KEY_ID });
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { iss: TEAM_ID, iat: 1700000000 });
  assert.equal(Buffer.from(sig, 'base64url').length, 64);   // raw r||s, not DER
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('JWT is cached for 50 minutes, then re-signed', async () => {
  const s = direct();
  await s.d.send(msg()); await s.d.send(msg());
  assert.equal(s.reqs[0].headers.authorization, s.reqs[1].headers.authorization);
  s.tick(51 * 60 * 1000);
  await s.d.send(msg());
  assert.notEqual(s.reqs[2].headers.authorization, s.reqs[0].headers.authorization);
});

test('host follows the phone env; headers and payload match the relay', async () => {
  const s = direct();
  await s.d.send(msg('sandbox')); await s.d.send(msg('production'));
  assert.equal(s.reqs[0].host, 'api.sandbox.push.apple.com');
  assert.equal(s.reqs[1].host, 'api.push.apple.com');
  const h = s.reqs[0].headers;
  assert.equal(h[':path'], `/3/device/${TOKEN}`);
  assert.equal(h['apns-topic'], A.DEFAULT_TOPIC);
  assert.equal(h['apns-push-type'], 'alert');
  assert.equal(h['apns-priority'], '10');
  assert.deepEqual(JSON.parse(s.reqs[0].payload), { aps: { alert: { title: 'Agent Office', body: 'P is waiting for you' }, sound: 'default', 'thread-id': 'p1' }, projectId: 'p1' });
  assert.equal(direct({ topic: 'com.example.app' }).d.configured(), true);
});

test('APNs result mapping: 200 ok, 410/BadDeviceToken/Unregistered drop, others skip', async () => {
  const cases = [
    [{ status: 200, body: '' }, { ok: true, drop: false }],
    [{ status: 410, body: '{"reason":"Unregistered"}' }, { ok: false, drop: true }],
    [{ status: 400, body: '{"reason":"BadDeviceToken"}' }, { ok: false, drop: true }],
    [{ status: 400, body: '{"reason":"BadTopic"}' }, { ok: false, drop: false }],
    [{ status: 429, body: '{"reason":"TooManyRequests"}' }, { ok: false, drop: false }],
    [{ status: 0, body: '' }, { ok: false, drop: false }],
  ];
  for (const [res, want] of cases) {
    const r = await direct({ res }).d.send(msg());
    assert.equal(r.ok, want.ok); assert.equal(r.drop, want.drop);
  }
  const s = direct({ res: { status: 403, body: '{"reason":"ExpiredProviderToken"}' } });
  await s.d.send(msg()); s.tick(1000); await s.d.send(msg());
  assert.notEqual(s.reqs[0].headers.authorization, s.reqs[1].headers.authorization);   // 403 resets the cached JWT
});

test('not configured without a key, bad ids, or a non-P-256 key', async () => {
  assert.equal(direct({ noKey: true }).d.configured(), false);
  assert.equal(A.parseP8('not a key'), null);
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.equal(A.parseP8(rsa), null);
  assert.ok(A.parseP8(PEM));
  assert.equal(A.decodeKey(A.encodeKey(PEM)), PEM);
  assert.equal(A.encodeKey(PEM).includes('\n'), false);   // one line, fits the token store
  const r = await direct({ noKey: true }).d.send(msg());
  assert.equal(r.ok, false);
});

// --- routing inside phone-push ---
function rig({ withDirect, relay = '', res = { ok: true, status: 200, drop: false } }) {
  const files = new Map(); const fetches = []; const sends = []; const logs = [];
  const p = createPhonePush({
    relayUrl: () => relay, body: (n) => `${n} is waiting`, log: (...a) => logs.push(a.join(' ')),
    fetch: async (url, init) => { fetches.push({ url, method: init.method }); return url.endsWith('/v1/register') ? { ok: true, status: 200, json: async () => ({ pushId: 'id1', pushSecret: 'secret-secret-1' }) } : { ok: true, status: 200, json: async () => ({}) }; },
    store: { load: (id) => files.get(id) || '', save: (id, s) => files.set(id, s), remove: (id) => files.delete(id), ids: () => [...files.keys()] },
    direct: withDirect ? { configured: () => withDirect.on !== false, send: async (m) => { sends.push(m); return res; } } : undefined,
  });
  return { p, files, fetches, sends, logs };
}

test('routing: a configured direct key wins; no relay call is made', async () => {
  const r = rig({ withDirect: {}, relay: 'https://relay.example' });
  assert.equal(await r.p.onToken('phone1', { token: TOKEN, env: 'sandbox' }), true);
  assert.equal(r.fetches.length, 0);
  assert.equal(await r.p.notifyWait({ id: 'p1', name: 'Proj' }, ['phone1']), 1);
  assert.equal(r.fetches.length, 0);
  assert.equal(r.sends.length, 1);
  assert.deepEqual({ token: r.sends[0].token, env: r.sends[0].env, body: r.sends[0].body, threadId: r.sends[0].threadId }, { token: TOKEN, env: 'sandbox', body: 'Proj is waiting', threadId: 'p1' });
});

test('routing: no direct key falls back to the relay; neither means off', async () => {
  const r = rig({ withDirect: { on: false }, relay: 'https://relay.example' });
  await r.p.onToken('phone1', { token: TOKEN, env: 'sandbox' });
  assert.equal(r.fetches.some((f) => f.url.endsWith('/v1/register')), true);
  await r.p.notifyWait({ id: 'p1', name: 'Proj' }, ['phone1']);
  assert.equal(r.sends.length, 0);
  assert.equal(r.fetches.some((f) => f.url.endsWith('/v1/notify')), true);
  const off = rig({ withDirect: { on: false }, relay: '' });
  assert.equal(await off.p.onToken('phone1', { token: TOKEN, env: 'sandbox' }), false);
});

test('direct mode keeps the rate limit, foreground rule and per-phone switch', async () => {
  let t = 1000;
  const files = new Map(); const sends = [];
  let connected = false;
  const p = createPhonePush({ relayUrl: () => '', body: () => 'x', now: () => t, isConnected: () => connected,
    store: { load: (id) => files.get(id) || '', save: (id, s) => files.set(id, s), remove: (id) => files.delete(id), ids: () => [...files.keys()] },
    direct: { configured: () => true, send: async (m) => { sends.push(m); return { ok: true, status: 200, drop: false }; } } });
  await p.onToken('ph', { token: TOKEN, env: 'production' });
  await p.notifyWait({ id: 'a', name: 'A' }, ['ph']); await p.notifyWait({ id: 'a', name: 'A' }, ['ph']);
  assert.equal(sends.length, 1);                           // coalesced within 60 s
  t += 61000; connected = true; p.onState('ph', { state: 'foreground' });
  await p.notifyWait({ id: 'a', name: 'A' }, ['ph']);
  assert.equal(sends.length, 1);                           // connected and foreground
  connected = false; p.setEnabled('ph', false); t += 61000;
  await p.notifyWait({ id: 'a', name: 'A' }, ['ph']);
  assert.equal(sends.length, 1);                           // switched off for this phone
});

test('direct error mapping: a dead token drops the registration, other failures keep it', async () => {
  const skip = rig({ withDirect: {}, res: { ok: false, status: 429, drop: false } });
  await skip.p.onToken('ph', { token: TOKEN, env: 'sandbox' });
  assert.equal(await skip.p.notifyWait({ id: 'p1', name: 'P' }, ['ph']), 0);
  assert.equal(skip.p.registered('ph'), true);
  const gone = rig({ withDirect: {}, res: { ok: false, status: 410, drop: true } });
  await gone.p.onToken('ph', { token: TOKEN, env: 'sandbox' });
  await gone.p.notifyWait({ id: 'p1', name: 'P' }, ['ph']);
  assert.equal(gone.p.registered('ph'), false);
});

// --- the key never leaks ---
test('the .p8 never appears in state, logs, the renderer view or relay traffic', async () => {
  const body = PEM.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const s = direct({ res: { status: 400, body: '{"reason":"BadTopic"}' } });
  await s.d.send(msg());
  assert.equal(s.logs.join('\n').includes(body), false);
  assert.equal(s.logs.join('\n').includes(TOKEN), false);
  assert.equal(s.logs.join('\n').includes('bearer'), false);
  // The wiring in main.js: key text is only ever read through the sealed store; settings in state are ids, never the key.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /apnsKeyStore\(\)\.save\('key', APNS\.encodeKey\(text\)\)/);
  assert.match(main, /if \(!safeStorage\.isEncryptionAvailable\(\)\) return \{ ok: false, error: 'no-keychain'/);
  assert.match(main, /apnsKeySet: apnsKeySet\(\)/);
  assert.equal(/state\.apnsKey\b|apnsKey:|apnsKeyText/.test(main), false);
  const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.equal(/ipcRenderer\.invoke\('push:[a-zA-Z]*'(?:, [^)]*)\)/.test(pre.replace(/ipcRenderer\.invoke\('push:(chooseKey|removeKey)'\)/g, '')), false);   // no IPC takes key text from the renderer
  // A stored direct registration holds the device token only, no key material.
  const r = rig({ withDirect: {} });
  await r.p.onToken('ph', { token: TOKEN, env: 'sandbox' });
  assert.equal([...r.files.values()].some((v) => v.includes(body)), false);
});
