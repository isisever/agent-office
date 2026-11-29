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
  await s.d.send(msg()); s.tick(21 * 60 * 1000); await s.d.send(msg()); await s.d.send(msg());
  assert.notEqual(s.reqs[0].headers.authorization, s.reqs[2].headers.authorization);   // an expired 403 (token older than 20 min) resets the cached JWT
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
  assert.match(main, /if \(!APNS\.canSeal\(safeStorage\)\) return \{ ok: false, error: 'no-keychain'/);
  assert.match(main, /apnsKeySet: apnsKeySet\(\)/);
  assert.equal(/state\.apnsKey\b|apnsKey:|apnsKeyText/.test(main), false);
  const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.equal(/ipcRenderer\.invoke\('push:[a-zA-Z]*'(?:, [^)]*)\)/.test(pre.replace(/ipcRenderer\.invoke\('push:(chooseKey|removeKey)'\)/g, '')), false);   // no IPC takes key text from the renderer
  // A stored direct registration holds the device token only, no key material.
  const r = rig({ withDirect: {} });
  await r.p.onToken('ph', { token: TOKEN, env: 'sandbox' });
  assert.equal([...r.files.values()].some((v) => v.includes(body)), false);
});

// ---- review fixes (direct-mode review of 32f8ddc) ----
const http2 = require('node:http2');
const os = require('os');
const { execFileSync } = require('child_process');
const { EventEmitter } = require('events');

test('canSeal refuses the basic_text and unknown backends and an unavailable keychain', () => {
  const ss = (avail, backend) => ({ isEncryptionAvailable: () => avail, ...(backend === undefined ? {} : { getSelectedStorageBackend: () => backend }) });
  assert.equal(A.canSeal(ss(true, 'basic_text')), false);
  assert.equal(A.canSeal(ss(true, 'unknown')), false);
  assert.equal(A.canSeal(ss(false, 'gnome_libsecret')), false);
  assert.equal(A.canSeal(ss(true, 'gnome_libsecret')), true);
  assert.equal(A.canSeal(ss(true)), true);   // macOS / Windows have no backend call
  assert.equal(A.canSeal({ isEncryptionAvailable: () => { throw new Error('x'); } }), false);
});

test('strictSafeStorage never lets the token store fall back to plaintext', () => {
  const weak = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text', encryptString: (t) => Buffer.from(t) };
  const s = A.strictSafeStorage(weak);
  assert.equal(s.isEncryptionAvailable(), true);   // so tokenStore takes the sealed path, which then throws and writes nothing
  assert.throws(() => s.encryptString('k'));
  const MS = require('../src/mcp-servers.js');
  const SEALED = require('../src/sealed.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-store-'));
  const store = MS.tokenStore(dir, s, SEALED.PURPOSE.APNS_KEY);
  assert.equal(store.save('key', 'AAAA'), false);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.(txt|bin)$/.test(f)), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Key ID and Team ID are trimmed and upper-cased; a malformed value is reported, not saved', () => {
  assert.equal(A.normalizeId(' abc123defg '), 'ABC123DEFG');
  const ok = A.settingChanges({ apnsKeyId: ' abc123defg ', apnsTeamId: 'team123456', apnsTopic: ' com.x.y ' }, {});
  assert.deepEqual(ok, { changes: { apnsKeyId: 'ABC123DEFG', apnsTeamId: 'TEAM123456', apnsTopic: 'com.x.y' }, invalid: [] });
  const bad = A.settingChanges({ apnsKeyId: 'short', apnsTeamId: 'TEAM12345!', apnsTopic: 'a b' }, { apnsKeyId: 'ABC123DEFG' });
  assert.deepEqual(bad, { changes: {}, invalid: ['apnsKeyId', 'apnsTeamId', 'apnsTopic'] });
  assert.deepEqual(A.settingChanges({ apnsKeyId: '' }, { apnsKeyId: 'ABC123DEFG' }), { changes: { apnsKeyId: '' }, invalid: [] });   // empty clears
  assert.deepEqual(A.settingChanges({ apnsKeyId: 'ABC123DEFG' }, { apnsKeyId: 'ABC123DEFG' }), { changes: {}, invalid: [] });   // unchanged
});

test('readKeyFile reads a regular .p8 and refuses a directory, a FIFO and a big file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-file-'));
  const good = path.join(dir, 'k.p8');
  fs.writeFileSync(good, PEM);
  assert.equal(A.readKeyFile(good), PEM);
  assert.equal(A.readKeyFile(dir), '');
  const big = path.join(dir, 'big.p8');
  fs.writeFileSync(big, 'x'.repeat(5000));
  assert.equal(A.readKeyFile(big), '');
  const fifo = path.join(dir, 'pipe.p8');
  try { execFileSync('mkfifo', [fifo]); assert.equal(A.readKeyFile(fifo), ''); } catch (e) { if (e.code !== 'ENOENT') throw e; }   // returns at once, does not block
  assert.equal(A.readKeyFile(path.join(dir, 'missing.p8')), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a 403 resets the JWT cache only for ExpiredProviderToken, and not before the 20-minute re-sign limit', async () => {
  const mk = (reason) => direct({ res: { status: 403, body: JSON.stringify({ reason }) } });
  const jwts = (r) => r.reqs.map((q) => q.headers.authorization);
  // wrong key / team: never re-signed, even long after
  const a = mk('InvalidProviderToken');
  await a.d.send(msg()); a.tick(25 * 60 * 1000); await a.d.send(msg());
  assert.equal(jwts(a)[0], jwts(a)[1]);
  // expired, but the token is younger than 20 minutes: kept (no hammering)
  const b = mk('ExpiredProviderToken');
  await b.d.send(msg()); b.tick(5 * 60 * 1000); await b.d.send(msg()); b.tick(1000); await b.d.send(msg());
  assert.equal(new Set(jwts(b)).size, 1);
  // expired and old enough: a fresh token is signed
  const c = mk('ExpiredProviderToken');
  await c.d.send(msg()); c.tick(21 * 60 * 1000); await c.d.send(msg()); await c.d.send(msg());
  assert.notEqual(jwts(c)[0], jwts(c)[2]);
});

test('a failed key read keeps direct mode on: the next push-token does not re-register via the relay', async () => {
  let broken = false;
  const d = A.createApnsDirect({ keyPresent: () => true, keyText: () => { if (broken) throw new Error('decrypt'); return PEM; }, keyId: () => KEY_ID, teamId: () => TEAM_ID, topic: () => '', request: async () => ({ status: 200, body: '' }) });
  assert.equal(d.configured(), true);
  broken = true;
  assert.equal(d.configured(), true);
  assert.deepEqual(await d.send(msg()), { ok: false, status: 0, drop: false });   // the send fails; it does not throw
  // keyPresent itself failing keeps the last known state
  let present = true;
  const e = A.createApnsDirect({ keyPresent: () => { if (!present) throw new Error('x'); return true; }, keyText: () => PEM, keyId: () => KEY_ID, teamId: () => TEAM_ID, topic: () => '' });
  assert.equal(e.configured(), true); present = false;
  assert.equal(e.configured(), true);
  // through the phone-push: no relay call, the direct registration is kept
  const files = new Map(); const fetches = [];
  const p = createPhonePush({ relayUrl: () => 'https://relay.example.com', body: () => 'x', fetch: async (u) => { fetches.push(u); return { ok: true, status: 200, json: async () => ({}) }; },
    store: { load: (id) => files.get(id) || '', save: (id, s) => files.set(id, s), remove: (id) => files.delete(id), ids: () => [...files.keys()] }, direct: d });
  assert.equal(await p.onToken('ph', { token: TOKEN, env: 'sandbox' }), true);
  assert.deepEqual(fetches, []);
});

/** A fake http2 client that never answers: records destroy / close and exposes the timeout callback. */
function fakeClient() {
  const c = new EventEmitter();
  c.calls = [];
  c.setTimeout = (ms, cb) => { c.timeoutCb = cb; };
  c.request = () => { const r = new EventEmitter(); r.setEncoding = () => {}; r.end = () => {}; c.req = r; return r; };
  c.destroy = () => { c.calls.push('destroy'); };
  c.close = () => { c.calls.push('close'); };
  return c;
}

test('http2Request destroys the session on timeout, error, GOAWAY and a closed stream (never close())', async () => {
  for (const trigger of [(c) => c.timeoutCb(), (c) => c.emit('error', new Error('x')), (c) => c.emit('goaway'), (c) => c.req.emit('close')]) {
    const c = fakeClient();
    const p = A.http2Request('h', { ':path': '/3/device/x' }, '{}', 8000, { connect: () => c });
    trigger(c);
    assert.deepEqual(await p, { status: 0, body: '' });
    assert.deepEqual(c.calls, ['destroy']);
  }
});

test('http2Request against a local self-signed HTTP/2 server', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-tls-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'),
      '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  } catch { t.skip('openssl is not available'); fs.rmSync(dir, { recursive: true, force: true }); return; }
  const cert = fs.readFileSync(path.join(dir, 'c.pem'));
  const seen = [];
  const server = http2.createSecureServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert });
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.on('data', (c) => { body += c; });
    stream.on('end', () => {
      seen.push({ method: headers[':method'], path: headers[':path'], auth: headers.authorization, topic: headers['apns-topic'], body });
      const reject = headers[':path'].endsWith('/bad');
      stream.respond({ ':status': reject ? 410 : 200 });
      stream.end(reject ? JSON.stringify({ reason: 'Unregistered' }) : '');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const connect = () => http2.connect(`https://localhost:${port}`, { ca: cert });
  try {
    const ok = await A.http2Request('api.sandbox.push.apple.com', { ':path': '/3/device/abc', authorization: 'bearer t', 'apns-topic': 'com.x.y' }, '{"aps":{}}', 4000, { connect });
    assert.deepEqual(ok, { status: 200, body: '' });
    assert.deepEqual(seen[0], { method: 'POST', path: '/3/device/abc', auth: 'bearer t', topic: 'com.x.y', body: '{"aps":{}}' });
    const gone = await A.http2Request('h', { ':path': '/3/device/bad' }, '{}', 4000, { connect });
    assert.equal(gone.status, 410);
    assert.equal(JSON.parse(gone.body).reason, 'Unregistered');
    // an untrusted certificate (no ca) is a network failure, not a throw
    const untrusted = await A.http2Request('h', { ':path': '/x' }, '{}', 4000, { connect: () => http2.connect(`https://localhost:${port}`) });
    assert.deepEqual(untrusted, { status: 0, body: '' });
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
