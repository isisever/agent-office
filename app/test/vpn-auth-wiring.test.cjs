'use strict';
// Auth-mode routing, forget, and the canary rule: a secret never reaches argv, logs, results or settings JSON.
const test = require('node:test');
const assert = require('node:assert/strict');
const AUTH = require('../src/vpn-auth.js');
const VMFA = require('../src/vpn-mfa.js');

const PW = 'CANARY-pw-7f3a', OTP = '482913';
const mem = () => { const m = new Map(); return { m, load: async (id) => m.get(id) ?? null, save: async (id, v) => { m.set(id, v); return true; }, remove: async (id) => { m.delete(id); } }; };
const broker = (answers, asked) => ({ askCode: async (r) => { asked.push(r.kind || 'code'); return answers.shift(); } });
const mk = (authMode, answers, secrets, asked, calls) => ({
  getMfa: () => ({ ovpn: { mode: 'ask' } }), authMode: () => authMode, secrets, broker: broker(answers, asked), tab: 't', connectWaitMs: 0, sleep: async () => {},
  vpn: { adapterOf: () => ({ id: 'openvpn', acceptsCode: true, upWithCode: async (n, c, h, o) => { calls.push({ c, o }); } }), status: async () => 'connected', codeFor: async () => null },
});
const p = { id: 'openvpn:x', name: 'x' };

test('password mode asks once, remembers on request, then reuses without asking', async () => {
  const s = mem(), asked = [], calls = [];
  await VMFA.upWithMfa(p, mk('password', [{ status: 'ok', code: PW, remember: true }], s, asked, calls));
  assert.deepEqual(asked, ['password']);
  assert.equal(calls[0].o.pass, PW); assert.equal(calls[0].c, ''); assert.equal(calls[0].o.append, true);
  asked.length = 0;
  await VMFA.upWithMfa(p, mk('password', [], s, asked, calls));
  assert.deepEqual(asked, []);
  assert.equal(calls[1].o.pass, PW);
});
test('a wrong remembered OpenVPN password is forgotten when the client stops', async () => {
  const s = mem(), calls = [];
  s.m.set(p.id, PW);
  const d = mk('password', [], s, [], calls);
  d.vpn.status = async () => 'disconnected';
  const r = await VMFA.upWithMfa(p, d);
  assert.equal(r.ok, false);
  assert.equal(s.m.has(p.id), false);
});
test('password-otp asks the code every time and joins in memory only', async () => {
  const s = mem(), asked = [], calls = [];
  s.m.set(p.id, PW);
  await VMFA.upWithMfa(p, mk('password-otp', [{ status: 'ok', code: OTP }], s, asked, calls));
  assert.deepEqual(asked, ['code']);
  assert.equal(calls[0].c, OTP); assert.equal(calls[0].o.pass, PW); assert.equal(calls[0].o.append, true);
});
test('otp mode asks only the code (no password, no append)', async () => {
  const asked = [], calls = [];
  await VMFA.upWithMfa(p, mk('otp', [{ status: 'ok', code: OTP }], mem(), asked, calls));
  assert.deepEqual(asked, ['code']); assert.equal(calls[0].o.pass, ''); assert.equal(calls[0].o.append, false);
});
test('not remembered without the Remember tick; cancel returns an error without secrets', async () => {
  const s = mem(), asked = [], calls = [];
  await VMFA.upWithMfa(p, mk('password', [{ status: 'ok', code: PW }], s, asked, calls));
  assert.equal(s.m.size, 0);
  const r = await VMFA.upWithMfa(p, mk('password', [{ status: 'cancelled' }], s, [], []));
  assert.equal(r.ok, false); assert.ok(!JSON.stringify(r).includes(PW));
});
test('forget removes the remembered password', async () => {
  const s = mem(); s.m.set(p.id, PW);
  await AUTH.forget(p, { secrets: s });
  assert.equal(s.m.size, 0);
});
test('settings model holds modes only, never a secret', () => {
  const next = AUTH.withAuthMode({}, p.id, 'password-otp');
  const json = JSON.stringify(next);
  assert.equal(AUTH.authModeOf(next, p.id), 'password-otp');
  assert.ok(!json.includes(PW) && !json.includes(OTP));
  assert.equal(AUTH.authModeOf(AUTH.withAuthMode(next, p.id, 'saved'), p.id), 'saved');
});
test('broker: remember is honoured only when the card allowed it', () => {
  const sent = [];
  const b = VMFA.createCodeBroker({ send: (c, r) => sent.push(r), setTimeout: () => 0, clearTimeout: () => {}, newId: () => 'i1' });
  const pr = b.askCode({ profile: p, kind: 'password', canRemember: false });
  b.submit('i1', PW, true);
  return pr.then((r) => { assert.deepEqual(r, { status: 'ok', code: PW }); assert.ok(!JSON.stringify(sent).includes(PW)); });
});
