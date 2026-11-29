import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import worker, { __resetJwtCache } from '../src/index.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const P8 = privateKey.export({ type: 'pkcs8', format: 'pem' });
const TOKEN = 'ab'.repeat(32);

function makeKv() {
  const m = new Map();
  return {
    m,
    ttls: new Map(),
    failPut: false,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v, o) { if (this.failPut && k.startsWith('rl:')) throw new Error('KV put limit'); m.set(k, v); this.ttls.set(k, o && o.expirationTtl); },
    async delete(k) { m.delete(k); },
  };
}

let env;
let calls;
let apnsReply;
const realFetch = globalThis.fetch;

beforeEach(() => {
  __resetJwtCache();
  env = { PUSH_KV: makeKv(), APNS_KEY_P8: P8, APNS_KEY_ID: 'KEYID12345', APNS_TEAM_ID: 'TEAM123456', APNS_TOPIC: 'com.example.app' };
  calls = [];
  apnsReply = () => new Response('', { status: 200 });
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return apnsReply(); };
});

const req = (method, path, body, headers = {}) =>
  worker.fetch(new Request(`https://relay.test${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }), env);

async function register(envName = 'sandbox') {
  const r = await req('POST', '/v1/register', { deviceToken: TOKEN, env: envName });
  assert.equal(r.status, 200);
  return r.json();
}
const notify = (reg, extra = {}) =>
  req('POST', '/v1/notify',
    { pushId: reg.pushId, title: 'Agent Office', body: 'proj is waiting for you', threadId: 'p1', data: { projectId: 'p1' }, ...extra },
    { authorization: `Bearer ${reg.pushSecret}` });

test('register stores hashed secret and returns credentials', async () => {
  const reg = await register();
  assert.match(reg.pushId, /^[0-9a-f]{32}$/);
  const stored = JSON.parse(env.PUSH_KV.m.get(`dev:${reg.pushId}`));
  assert.equal(stored.token, TOKEN);
  assert.notEqual(stored.secretHash, reg.pushSecret);
  assert.equal(stored.secretHash.length, 64);
});

test('register validates input and size', async () => {
  assert.equal((await req('POST', '/v1/register', { deviceToken: 'zz', env: 'sandbox' })).status, 400);
  assert.equal((await req('POST', '/v1/register', { deviceToken: TOKEN, env: 'dev' })).status, 400);
  assert.equal((await req('POST', '/v1/register', 'not json')).status, 400);
  assert.equal((await req('POST', '/v1/register', { deviceToken: TOKEN, env: 'sandbox', pad: 'x'.repeat(5000) })).status, 413);
});

test('notify sends the expected APNs request (sandbox host)', async () => {
  const reg = await register('sandbox');
  const r = await notify(reg);
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, `https://api.sandbox.push.apple.com/3/device/${TOKEN}`);
  assert.equal(init.headers['apns-topic'], 'com.example.app');
  assert.equal(init.headers['apns-push-type'], 'alert');
  assert.equal(init.headers['apns-priority'], '10');
  assert.deepEqual(JSON.parse(init.body), {
    aps: { alert: { title: 'Agent Office', body: 'proj is waiting for you' }, sound: 'default', 'thread-id': 'p1' },
    projectId: 'p1',
  });
});

test('production env uses the production host', async () => {
  const reg = await register('production');
  await notify(reg);
  assert.match(calls[0].url, /^https:\/\/api\.push\.apple\.com\/3\/device\//);
});

test('JWT is a valid ES256 token and is cached', async () => {
  const reg = await register();
  await notify(reg);
  await notify(reg);
  const jwt1 = calls[0].init.headers.authorization.replace('bearer ', '');
  const jwt2 = calls[1].init.headers.authorization.replace('bearer ', '');
  assert.equal(jwt1, jwt2);
  const [h, c, s] = jwt1.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEYID12345' });
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).iss, 'TEAM123456');
  const v = createVerify('SHA256').update(`${h}.${c}`);
  assert.ok(v.verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
});

test('JWT is regenerated after the cache window', async () => {
  const reg = await register();
  await notify(reg);
  const realNow = Date.now;
  Date.now = () => realNow() + 51 * 60 * 1000;
  try { await notify(reg); } finally { Date.now = realNow; }
  assert.notEqual(calls[0].init.headers.authorization, calls[1].init.headers.authorization);
});

test('notify rejects bad or missing secret and unknown pushId', async () => {
  const reg = await register();
  const body = { pushId: reg.pushId, title: 't', body: 'b' };
  assert.equal((await req('POST', '/v1/notify', body)).status, 401);
  assert.equal((await req('POST', '/v1/notify', body, { authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await req('POST', '/v1/notify', { ...body, pushId: 'f'.repeat(32) }, { authorization: `Bearer ${reg.pushSecret}` })).status, 401);
  assert.equal(calls.length, 0);
});

test('notify validates fields and size limits', async () => {
  const reg = await register();
  assert.equal((await notify(reg, { title: '' })).status, 400);
  assert.equal((await notify(reg, { body: 'x'.repeat(301) })).status, 400);
  assert.equal((await notify(reg, { data: { projectId: 5 } })).status, 400);
  assert.equal((await notify(reg, { data: [] })).status, 400);
  assert.equal(calls.length, 0);
});

test('rate limit is 30 per minute per pushId', async () => {
  const reg = await register();
  for (let i = 0; i < 30; i++) assert.equal((await notify(reg)).status, 200);
  assert.equal((await notify(reg)).status, 429);
  const other = await register();
  assert.equal((await notify(other)).status, 200);
});

test('APNs 410 and BadDeviceToken delete the entry', async () => {
  let reg = await register();
  apnsReply = () => new Response(JSON.stringify({ reason: 'Unregistered' }), { status: 410 });
  assert.equal((await notify(reg)).status, 410);
  assert.equal(env.PUSH_KV.m.has(`dev:${reg.pushId}`), false);
  reg = await register();
  apnsReply = () => new Response(JSON.stringify({ reason: 'BadDeviceToken' }), { status: 400 });
  assert.equal((await notify(reg)).status, 410);
  assert.equal(env.PUSH_KV.m.has(`dev:${reg.pushId}`), false);
});

test('other APNs failures keep the entry and return 502', async () => {
  const reg = await register();
  apnsReply = () => new Response(JSON.stringify({ reason: 'TooManyRequests' }), { status: 429 });
  assert.equal((await notify(reg)).status, 502);
  assert.equal(env.PUSH_KV.m.has(`dev:${reg.pushId}`), true);
});

test('DELETE requires the secret and removes the entry', async () => {
  const reg = await register();
  assert.equal((await req('DELETE', '/v1/register', { pushId: reg.pushId }, { authorization: 'Bearer nope' })).status, 401);
  assert.equal(env.PUSH_KV.m.has(`dev:${reg.pushId}`), true);
  const r = await req('DELETE', '/v1/register', { pushId: reg.pushId }, { authorization: `Bearer ${reg.pushSecret}` });
  assert.equal(r.status, 200);
  assert.equal(env.PUSH_KV.m.has(`dev:${reg.pushId}`), false);
});

test('unknown routes and methods', async () => {
  assert.equal((await req('GET', '/nope')).status, 404);
  assert.equal((await req('GET', '/v1/notify')).status, 405);
});

test('nothing sensitive is logged', async () => {
  const logged = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a) => logged.push(a.join(' '));
  try {
    const reg = await register();
    apnsReply = () => new Response('{"reason":"BadDeviceToken"}', { status: 400 });
    await notify(reg);
  } finally { Object.assign(console, orig); }
  assert.equal(logged.length, 0);
});

test('register is rate limited per client', async () => {
  let last;
  for (let i = 0; i < 21; i++) last = await req('POST', '/v1/register', { deviceToken: TOKEN, env: 'sandbox' }, { 'cf-connecting-ip': '1.2.3.4' });
  assert.equal(last.status, 429);
});

test.after(() => { globalThis.fetch = realFetch; });

test('a failing rate-limit counter write still sends the push (fail open)', async () => {
  const reg = await register();
  env.PUSH_KV.failPut = true;
  const res = await req('POST', '/v1/notify', { pushId: reg.pushId, title: 'T', body: 'B' }, { authorization: `Bearer ${reg.pushSecret}` });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
});

test('device records carry a TTL, renewed by a delivered notify', async () => {
  const reg = await register();
  const key = `dev:${reg.pushId}`;
  assert.equal(env.PUSH_KV.ttls.get(key), 60 * 24 * 3600);
  env.PUSH_KV.ttls.delete(key);
  const res = await req('POST', '/v1/notify', { pushId: reg.pushId, title: 'T', body: 'B' }, { authorization: `Bearer ${reg.pushSecret}` });
  assert.equal(res.status, 200);
  assert.equal(env.PUSH_KV.ttls.get(key), 60 * 24 * 3600);
});
