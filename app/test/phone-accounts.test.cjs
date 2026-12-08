'use strict';
// The account quota list a phone sees: data shaping, the wire gate, and that no secret field can leak.
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { phoneAccounts } = require('../src/phone-accounts.js');
const W = require('../src/link-wire.js');
const C = require('../src/link-core.js');
const { Link } = require('../src/link.js');

const NOW = 1_000_000;
const SECRET = 'sk-ant-SECRET-TOKEN';
const MAIL = 'person@example.com';
const acc = (extra = {}) => ({ id: 'a1', label: 'Work', configDir: '/Users/x/.claude-work', email: MAIL, token: SECRET, oauthToken: SECRET,
  auth: { state: 'in', email: MAIL, headers: { authorization: SECRET } },
  usage: { fiveHour: { pct: 42.4, resetsAt: NOW + 3600_000 }, sevenDay: { pct: 80, resetsAt: NOW + 86400_000 }, updatedAt: NOW - 5 }, ...extra });

test('shapes remaining % and reset times', () => {
  const [r] = phoneAccounts([acc()], NOW);
  assert.deepEqual(r.fiveHour, { pct: 42, left: 58, resetsAt: NOW + 3600_000 });
  assert.deepEqual(r.week, { pct: 80, left: 20, resetsAt: NOW + 86400_000 });
  assert.equal(r.state, 'in');
  assert.equal(r.updatedAt, NOW - 5);
});

test('a window past its reset reads 0 % used; a limit in the future is kept', () => {
  const [r] = phoneAccounts([acc({ usage: { fiveHour: { pct: 99, resetsAt: NOW - 1 }, limited: { resetsAt: NOW + 10 } } })], NOW);
  assert.deepEqual(r.fiveHour, { pct: 0, left: 100, resetsAt: NOW - 1 });
  assert.equal(r.limitedUntil, NOW + 10);
  assert.equal(r.week, undefined);
});

test('no token, e-mail, path or header leaks into the shaped rows or the wire message', () => {
  const rows = phoneAccounts([acc()], NOW);
  const wire = W.validateCtl({ t: 'ctl-accounts-state', at: 1, accounts: rows.map((r) => ({ ...r, token: SECRET, email: MAIL })) });
  for (const text of [JSON.stringify(rows), JSON.stringify(wire)]) {
    assert.ok(!text.includes(SECRET) && !text.includes(MAIL) && !text.includes('/Users/') && !/token|email|configDir|headers/i.test(text), text);
  }
  assert.deepEqual(Object.keys(rows[0]).sort(), ['fiveHour', 'id', 'label', 'state', 'updatedAt', 'week']);
});

test('bad rows are skipped, the list is capped, junk usage does not throw', () => {
  const many = Array.from({ length: 30 }, (_, i) => acc({ id: `a${i}` }));
  assert.equal(phoneAccounts(many, NOW).length, 12);
  assert.deepEqual(phoneAccounts([null, { id: 3 }, { id: 'x' }, acc({ usage: { fiveHour: { pct: 'x' }, sevenDay: null } })], NOW).map((r) => r.id), ['a1']);
  assert.deepEqual(phoneAccounts(undefined, NOW), []);
});

test('wire validator rejects malformed state', () => {
  assert.equal(W.validateCtl({ t: 'ctl-accounts-state', at: 1, accounts: [{ id: 'a', label: 'L', state: 'bogus' }] }), null);
  assert.equal(W.validateCtl({ t: 'ctl-accounts-state', at: 1, accounts: [{ id: 'a', label: 'L', state: 'in', fiveHour: { pct: 101, left: 0 } }] }), null);
  assert.ok(W.validateCtl({ t: 'ctl-accounts-state', at: 1, accounts: [] }));
});

test('link sends the list on hello (ctl2 only) and on change only', () => {
  const pub = 'a'.repeat(64);
  const mk = (caps) => {
    const l = Object.create(Link.prototype);
    EventEmitter.call(l);
    const dev = { pub, name: 'Phone', kind: 'controller', own: false, ctl: true };
    Object.assign(l, { devices: [dev], secrets: { [pub]: 'ee'.repeat(32) }, peers: new Map(), sessOut: new Map(), sessOpens: new Map(), ctlConns: new Map(), ctlSeq: 0,
      now: () => 1000, ctlHq: 'idle', name: 'Desk', limiter: new C.RateLimiter({ now: () => 1000 }), queryLimiter: new C.RateLimiter({ burst: 16, everyMs: 2000, now: () => 1000 }),
      snap: { projects: [], workers: [], delivered: 0 } });
    l.sealed = () => l.devices;
    const sent = [];
    l.write = (conn, m) => sent.push(m);
    l.flushCtlAsks = () => {};
    const conn = { destroyed: false, destroy() {} };
    l.ctlConns.set(pub, { conn, sentJson: '', statuses: new Map() });
    l.handleCtl(conn, dev, { t: 'hello', v: 2, caps });
    return { l, sent };
  };
  const n = (s) => s.filter((m) => m.t === 'ctl-accounts-state').length;
  const a = mk(['ctl', 'sess', 'ctl2']);
  assert.equal(n(a.sent), 1);
  const rows = phoneAccounts([acc()], NOW);
  a.l.setAccounts(rows);
  assert.equal(n(a.sent), 2);
  a.l.setAccounts(rows);
  assert.equal(n(a.sent), 2);
  assert.ok(!JSON.stringify(a.sent).includes(SECRET));
  // a repeat hello (the phone's refresh, after the 2 s pace) resends the list
  a.l.now = () => 5000;
  a.l.handleCtl(a.l.ctlConns.get(pub).conn, a.l.devices[0], { t: 'hello', v: 2, caps: ['ctl', 'sess', 'ctl2'] });
  assert.equal(n(a.sent), 3);
  assert.equal(n(mk(['ctl', 'sess']).sent), 0);
});
