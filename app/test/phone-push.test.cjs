'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPhonePush, normalizeRelayUrl, encodeReg, decodeReg } = require('../src/phone-push.js');

function setup(over = {}) {
  const files = new Map();
  const calls = [];
  const logs = [];
  let t = 1000;
  let connected = false;
  const api = { relay: 'https://relay.example/', status: 200 };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: init.method, auth: init.headers.authorization, body });
    if (over.fail) throw new Error('boom');
    if (init.method === 'POST' && url.endsWith('/v1/register')) return { ok: true, status: 200, json: async () => ({ pushId: `id${calls.length}`, pushSecret: 'secret-secret-1' }) };
    return { ok: api.status < 400, status: api.status, json: async () => ({}) };
  };
  const p = createPhonePush({
    relayUrl: () => api.relay, body: (n) => `${n} is waiting for you`, fetch, now: () => t, log: (...a) => logs.push(a.join(' ')),
    isConnected: () => connected,
    store: { load: (id) => files.get(id) || '', save: (id, s) => files.set(id, s), remove: (id) => files.delete(id), ids: () => [...files.keys()] },
  });
  return { p, files, calls, logs, api, tick: (ms) => { t += ms; }, setConnected: (v) => { connected = v; } };
}
const TOKEN = 'ab'.repeat(32);

test('url normalising and the stored text round trip', () => {
  assert.equal(normalizeRelayUrl(' https://r.example/// '), 'https://r.example');
  assert.equal(normalizeRelayUrl(''), '');
  assert.equal(normalizeRelayUrl('ftp://x'), '');
  assert.deepEqual(decodeReg(encodeReg({ pushId: 'a1', pushSecret: 'sssssssss', pushEnabled: false })), { pushId: 'a1', pushSecret: 'sssssssss', pushEnabled: false, tokenHash: '' });
  const th = 'c'.repeat(64);
  assert.equal(decodeReg(encodeReg({ pushId: 'a1', pushSecret: 'sssssssss', tokenHash: th })).tokenHash, th);
  assert.equal(decodeReg('junk'), null);
});

test('push-token registers and stores per phone; off when the relay URL is empty', async () => {
  const s = setup();
  assert.equal(await s.p.handle('pubA', { t: 'push-token', token: TOKEN, env: 'sandbox' }), true);
  assert.equal(s.calls[0].url, 'https://relay.example/v1/register');
  assert.deepEqual(s.calls[0].body, { deviceToken: TOKEN, env: 'sandbox' });
  assert.equal(s.p.registered('pubA'), true);
  assert.equal(s.p.enabled('pubA'), true);
  s.api.relay = '';
  s.calls.length = 0;
  assert.equal(await s.p.handle('pubB', { t: 'push-token', token: TOKEN, env: 'production' }), false);
  assert.equal(await s.p.notifyWait({ id: 'p1', name: 'X' }, ['pubA']), 0);
  assert.equal(s.calls.length, 0);
});

test('bad tokens and envs are refused without a relay call', async () => {
  const s = setup();
  assert.equal(await s.p.handle('a', { t: 'push-token', token: 'zz', env: 'sandbox' }), false);
  assert.equal(await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'dev' }), false);
  assert.equal(s.calls.length, 0);
});

test('push-off and unpair delete the registration remotely and locally', async () => {
  const s = setup();
  await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' });
  await s.p.handle('a', { t: 'push-off' });
  assert.equal(s.calls.at(-1).method, 'DELETE');
  assert.equal(s.calls.at(-1).auth, 'Bearer secret-secret-1');
  assert.equal(s.p.registered('a'), false);
  await s.p.handle('b', { t: 'push-token', token: TOKEN, env: 'sandbox' });
  await s.p.onUnpair('b');
  assert.equal(s.p.registered('b'), false);
});

test('a re-registration replaces the old one and keeps the toggle', async () => {
  const s = setup();
  await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' });
  s.p.setEnabled('a', false);
  await s.p.handle('a', { t: 'push-token', token: 'cd'.repeat(32), env: 'sandbox' });
  assert.equal(s.p.enabled('a'), false);
  assert.equal(s.calls.at(-1).method, 'DELETE');
});

test('notify only phones that are not connected-and-foreground, coalesced per project for 60 s', async () => {
  const s = setup();
  await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' });
  s.calls.length = 0;
  s.setConnected(true);
  s.p.onState('a', { state: 'foreground' });
  assert.equal(await s.p.notifyWait({ id: 'p1', name: 'Shop' }), 0);
  s.p.onState('a', { state: 'background' });
  assert.equal(await s.p.notifyWait({ id: 'p1', name: 'Shop' }), 1);
  assert.equal(s.calls[0].url, 'https://relay.example/v1/notify');
  assert.deepEqual(s.calls[0].body, { pushId: 'id1', title: 'Agent Office', body: 'Shop is waiting for you', threadId: 'p1', data: { projectId: 'p1' } });
  assert.equal(await s.p.notifyWait({ id: 'p1', name: 'Shop' }), 0);   // coalesced
  assert.equal(await s.p.notifyWait({ id: 'p2', name: 'Other' }), 1);  // another project
  s.tick(61000);
  assert.equal(await s.p.notifyWait({ id: 'p1', name: 'Shop' }), 1);
});

test('a dropped link is background; a disabled phone is skipped', async () => {
  const s = setup();
  await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' });
  s.setConnected(true);
  s.p.onState('a', { state: 'foreground' });
  s.p.onDisconnect('a');
  s.setConnected(false);
  assert.equal(await s.p.notifyWait({ id: 'p1', name: 'S' }), 1);
  s.p.setEnabled('a', false);
  assert.equal(await s.p.notifyWait({ id: 'p9', name: 'S' }), 0);
});

test('failures are silent and logs hold no secrets', async () => {
  const s = setup({ fail: true });
  assert.equal(await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' }), false);
  const s2 = setup();
  await s2.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' });
  s2.api.status = 500;
  assert.equal(await s2.p.notifyWait({ id: 'p1', name: 'S' }), 0);
  for (const l of [...s.logs, ...s2.logs]) assert.ok(!l.includes('secret') && !l.includes(TOKEN) && !l.includes('relay.example'));
});

for (const [status, dropped] of [[401, true], [410, true], [400, false], [413, false], [429, false], [502, false]]) {
  test(`a relay ${status} ${dropped ? 'drops' : 'keeps'} the registration, no retry`, async () => {
    const s = setup();
    await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' });
    s.calls.length = 0;
    s.api.status = status;
    assert.equal(await s.p.notifyWait({ id: 'p1', name: 'S' }), 0);
    assert.equal(s.calls.length, 1);
    assert.equal(s.p.registered('a'), !dropped);
    if (dropped) {   // the next push-token registers again
      s.api.status = 200;
      assert.equal(await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' }), true);
      assert.equal(s.p.registered('a'), true);
    }
  });
}

test('link-wire whitelists exactly push-token, push-off and app-state with validated fields', () => {
  const W = require('../src/link-wire.js');
  assert.deepEqual(W.validatePush({ t: 'push-token', type: 'push-token', token: TOKEN, env: 'sandbox', extra: 1 }), { t: 'push-token', token: TOKEN, env: 'sandbox' });
  assert.equal(W.validatePush({ t: 'push-token', token: 'xyz', env: 'sandbox' }), null);
  assert.equal(W.validatePush({ t: 'push-token', token: 'a'.repeat(201), env: 'sandbox' }), null);
  assert.equal(W.validatePush({ t: 'push-token', token: TOKEN, env: 'prod' }), null);
  assert.deepEqual(W.validatePush({ t: 'push-off' }), { t: 'push-off' });
  assert.deepEqual(W.validatePush({ t: 'app-state', state: 'background' }), { t: 'app-state', state: 'background' });
  assert.equal(W.validatePush({ t: 'app-state', state: 'active' }), null);
  assert.equal(W.validatePush({ type: 'push-off' }), null);   // the key is `t`
  assert.equal(W.validatePush({ t: 'ctl-hq', id: 'a', text: 'x' }), null);
  assert.equal(W.validatePush(null), null);
});

test('http relay URLs are refused except localhost and 127.0.0.1', () => {
  assert.equal(normalizeRelayUrl('http://relay.example'), '');
  assert.equal(normalizeRelayUrl('http://192.168.1.5:8787'), '');
  assert.equal(normalizeRelayUrl('http://localhost:8787/'), 'http://localhost:8787');
  assert.equal(normalizeRelayUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.equal(normalizeRelayUrl('https://relay.example'), 'https://relay.example');
});

test('an unchanged token does not register again; a new token or env does', async () => {
  const s = setup();
  assert.equal(await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' }), true);
  assert.equal(await s.p.handle('a', { t: 'push-token', token: TOKEN.toUpperCase(), env: 'sandbox' }), true);
  assert.equal(s.calls.length, 1);
  await s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'production' });
  assert.equal(s.calls.filter((c) => c.method === 'POST').length, 2);
});

test('concurrent identical tokens produce one registration', async () => {
  const s = setup();
  const r = await Promise.all([1, 2, 3].map(() => s.p.handle('a', { t: 'push-token', token: TOKEN, env: 'sandbox' })));
  assert.deepEqual(r, [true, true, true]);
  assert.equal(s.calls.length, 1);
});
