// Phone Team wire (cap 'team'): gating on team mode, the member list shape, avatar sha + size limit, team:<staffId> routing.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const C = require('../src/link-core.js');
const W = require('../src/link-wire.js');
const AV = require('../src/avatar-core.js');
const TW = require('../src/team-wire.js');
const { Link } = require('../src/link.js');

function fakeLink(caps, teamOn = true) {
  const pub = 'cc'.repeat(32);
  const l = Object.create(Link.prototype);
  EventEmitter.call(l);
  const dev = { pub, name: 'Phone', kind: 'controller', own: false, ctl: true };
  Object.assign(l, { devices: [dev], secrets: { [pub]: 'ee'.repeat(32) }, peers: new Map(), sessOut: new Map(), sessOpens: new Map(), ctlConns: new Map(), ctlSeq: 0,
    now: () => 1000, ctlHq: 'idle', name: 'Desk', limiter: new C.RateLimiter({ now: () => 1000 }), queryLimiter: new C.RateLimiter({ burst: 16, everyMs: 2000, now: () => 1000 }),
    teamOn: () => l.teamIsOn, teamIsOn: teamOn, snap: { projects: [{ id: 'p1', name: 'Alpha', engine: 'claude', status: 'idle', working: 0, attention: null }], workers: [], delivered: 0 } });
  l.sealed = () => l.devices;
  const sent = [];
  l.write = (conn, m) => sent.push(m);
  l.emit = EventEmitter.prototype.emit.bind(l);
  l.on = EventEmitter.prototype.on.bind(l);
  l.listenerCount = EventEmitter.prototype.listenerCount.bind(l);
  const conn = { destroyed: false, destroy() { this.destroyed = true; } };
  l.handleCtl(conn, dev, { t: 'hello', v: 2, caps });
  l.ctlConns.set(pub, { conn, sentJson: '', statuses: new Map() });
  return { l, dev, conn, sent };
}
const TEAM_CAPS = ['ctl', 'sess', 'ctl2', 'team'];

test('helloCaps advertises team only while team mode is on; a phone needs team and ctl2', () => {
  const on = fakeLink(TEAM_CAPS, true);
  const off = fakeLink(TEAM_CAPS, false);
  assert.ok(on.l.helloCaps().includes('team'));
  assert.ok(!off.l.helloCaps().includes('team'));
  assert.ok(on.l.team(on.dev.pub));
  assert.ok(!off.l.team(off.dev.pub));
  assert.ok(!fakeLink(['ctl', 'sess', 'team'], true).l.team('cc'.repeat(32)));   // no ctl2
  assert.ok(!fakeLink(['ctl', 'sess', 'ctl2'], true).l.team('cc'.repeat(32)));   // did not announce team
});

test('ctl-team: list shape, caps and clipping', () => {
  const row = { id: 's-abc123', name: 'N'.repeat(100), role: 'R'.repeat(80), avatar: null, preview: `  hi\n${'x'.repeat(300)}`, mine: true, at: 12.7, running: true };
  const m = TW.cleanMember(row);
  assert.equal(m.name.length, 80);
  assert.equal(m.role.length, 60);
  assert.ok(m.lastPreview.text.length <= 140 && !m.lastPreview.text.includes('\n'));
  assert.equal(m.lastPreview.mine, true);
  assert.equal(m.at, 12);
  assert.equal(m.running, true);
  assert.equal(m.avatar.kind, 'mascot');
  assert.deepEqual(TW.cleanMember(row).avatar, TW.defaultAvatar('s-abc123'));   // deterministic
  assert.equal(TW.cleanMember({ ...row, id: 'bad id' }), null);
  assert.equal(TW.cleanMembers(Array.from({ length: 80 }, (_, i) => ({ ...row, id: `s-${String(i).padStart(6, '0')}` }))).length, 50);
  assert.equal(W.validateCtl({ t: 'ctl-team', id: 'a', members: Array.from({ length: 51 }, () => row) }), null);
  assert.deepEqual(W.validateCtl({ t: 'ctl-team', id: 'a' }), { t: 'ctl-team', id: 'a' });
  // the link asks the host and answers; a phone without the cap is dropped
  const x = fakeLink(TEAM_CAPS);
  x.l.on('ctl-team', ({ reply }) => reply([row]));
  x.l.handleCtl(x.conn, x.dev, { t: 'ctl-team', id: 'q1' });
  assert.equal(x.sent.at(-1).t, 'ctl-team');
  assert.equal(x.sent.at(-1).members[0].id, 's-abc123');
  const n = fakeLink(['ctl', 'sess', 'ctl2'], true);
  n.l.on('ctl-team', () => assert.fail('must not reach the host'));
  const before = n.sent.length;
  n.l.handleCtl(n.conn, n.dev, { t: 'ctl-team', id: 'q1' });
  assert.equal(n.sent.length, before);
});

test('ctl-avatar: only a 64-hex sha, answers data under the size limit, not-found otherwise', () => {
  assert.equal(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: 'A'.repeat(64) }), null);
  assert.equal(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: 'a'.repeat(63) }), null);
  assert.equal(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: '../'.repeat(20) + 'ab' }), null);
  assert.ok(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: 'a'.repeat(64) }));
  assert.equal(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: 'a'.repeat(64), data: Buffer.alloc(AV.PHOTO_MAX_BYTES + 3000, 1).toString('base64') }), null);
  assert.ok(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: 'a'.repeat(64), data: Buffer.from([0xff, 0xd8, 1]).toString('base64') }));
  assert.equal(W.validateCtl({ t: 'ctl-avatar', id: 'a', hash: 'a'.repeat(64), error: 'other' }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-av-'));
  try {
    const small = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(100, 7)]);
    const big = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(AV.PHOTO_MAX_BYTES, 7)]);
    const png = Buffer.alloc(50, 1);
    const hs = [small, big, png].map((b) => { const h = crypto.createHash('sha256').update(b).digest('hex'); fs.writeFileSync(path.join(dir, `${h}.jpg`), b); return h; });
    assert.equal(TW.avatarPayload(dir, hs[0]), small.toString('base64'));
    assert.equal(TW.avatarPayload(dir, hs[1]), null);   // over the cap
    assert.equal(TW.avatarPayload(dir, hs[2]), null);   // not a JPEG
    assert.equal(TW.avatarPayload(dir, 'f'.repeat(64)), null);   // unknown
    assert.equal(TW.avatarPayload(dir, '../x'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const x = fakeLink(TEAM_CAPS);
  x.l.on('ctl-avatar', ({ reply }) => reply(null));
  x.l.handleCtl(x.conn, x.dev, { t: 'ctl-avatar', id: 'a1', hash: 'b'.repeat(64) });
  assert.deepEqual(x.sent.at(-1), { t: 'ctl-avatar', id: 'a1', hash: 'b'.repeat(64), error: 'not-found' });
});

test('team:<staffId> ids route through sess-open and ctl-send only for a team phone; other colon ids stay refused', () => {
  const ok = fakeLink(TEAM_CAPS);
  const opened = [];
  ok.l.on('sess-open', (e) => opened.push(e.project));
  ok.l.handleCtl(ok.conn, ok.dev, { t: 'sess-open', id: 'a', project: 'team:s-abc123' });
  assert.deepEqual(opened, ['team:s-abc123']);
  ok.l.handleCtl(ok.conn, ok.dev, { t: 'sess-open', id: 'b', project: 'team:bogus' });
  ok.l.handleCtl(ok.conn, ok.dev, { t: 'sess-open', id: 'c', project: 'p1:tab' });
  assert.deepEqual(opened, ['team:s-abc123']);
  assert.deepEqual(ok.sent.slice(-2).map((m) => [m.t, m.reason]), [['sess-end', 'unknown-project'], ['sess-end', 'unknown-project']]);
  // team mode off, or no team cap: refused
  for (const x of [fakeLink(TEAM_CAPS, false), fakeLink(['ctl', 'sess', 'ctl2'], true)]) {
    const got = [];
    x.l.on('sess-open', (e) => got.push(e.project));
    x.l.handleCtl(x.conn, x.dev, { t: 'sess-open', id: 'a', project: 'team:s-abc123' });
    assert.deepEqual(got, []);
    assert.equal(x.sent.at(-1).reason, 'unknown-project');
  }
  // ctl-send reaches the host for a team id, never for a desk id
  const sends = [];
  ok.l.on('ctl-op', (e) => { if (e.op === 'send') sends.push(e.project); });
  ok.l.handleCtl(ok.conn, ok.dev, { t: 'ctl-send', id: 's1', project: 'team:s-abc123', text: 'hi' });
  ok.l.handleCtl(ok.conn, ok.dev, { t: 'ctl-send', id: 's2', project: 'p1:desk', text: 'hi' });
  assert.deepEqual(sends, ['team:s-abc123']);
  assert.equal(TW.memberOfProjectId('team:s-abc123'), 's-abc123');
  assert.equal(TW.memberOfProjectId('team:s-abc123:x'), '');
  assert.equal(TW.memberOfProjectId('p1'), '');
});

test('ctl-team-changed: validated, pushed only to team phones while team mode is on', () => {
  assert.deepEqual(W.validateCtl({ t: 'ctl-team-changed', at: 5 }), { t: 'ctl-team-changed', at: 5 });
  assert.equal(W.validateCtl({ t: 'ctl-team-changed' }), null);
  const a = fakeLink(TEAM_CAPS);
  a.l.setTeamChanged();
  assert.deepEqual(a.sent.at(-1), { t: 'ctl-team-changed', at: 1000 });
  const off = fakeLink(TEAM_CAPS, false);
  const n = off.sent.length;
  off.l.setTeamChanged();
  assert.equal(off.sent.length, n);
  const old = fakeLink(['ctl', 'sess', 'ctl2'], true);
  const m = old.sent.length;
  old.l.setTeamChanged();
  assert.equal(old.sent.length, m);
});

test('a phone cannot close a member chat (it is not a closable tab)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  const i = src.indexOf('if (TC.isTeamLineId(id)) {   // cap \'team\'');
  assert.ok(i > 0);
  const block = src.slice(i, src.indexOf('if (op === \'close\') return ctlClose', i));
  assert.match(block, /if \(op === 'close'\) return 'unknown-project';/);
  assert.match(block, /op === 'send' && !terms\.has\(id\) && \(String\(text/);
});

test('ctl-team reply is capped under one frame with truncated:true (50 multi-byte members)', () => {
  const wide = '日本語'.repeat(60);
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: `s-${String(i).padStart(6, '0')}`, name: wide, role: wide, avatar: null, preview: wide, mine: false, at: 1, running: false }));
  const clean = TW.cleanMembers(rows);
  const line = W.validateCtl({ t: 'ctl-team', id: 'q', members: clean });
  assert.ok(line && Buffer.byteLength(JSON.stringify(line)) < W.MAX_FRAME);
  const fit = TW.fitMembers(clean, 20000);   // a small budget forces trimming, then dropping the tail
  assert.equal(fit.truncated, true);
  assert.ok(fit.members.length > 0 && fit.members.length < 50);
  assert.ok(Buffer.byteLength(JSON.stringify(fit.members)) <= 20000);
  assert.ok([...fit.members[0].name].length <= 40);
  assert.equal(TW.fitMembers(clean).truncated, false);
  assert.equal(line.truncated, undefined);
});

test('team mode flipping re-sends the hello caps to a connected phone, once per change', () => {
  const x = fakeLink(TEAM_CAPS, false);
  x.l.capsSentKey = x.l.helloCaps().join(',');
  const n = x.sent.length;
  x.l.setTeamChanged();
  assert.equal(x.sent.length, n);   // nothing flipped: no hello
  x.l.teamIsOn = true;
  x.l.setTeamChanged();
  const hello = x.sent.slice(n).find((m) => m.t === 'hello');
  assert.ok(hello && hello.caps.includes('team'));
  const k = x.sent.length;
  x.l.setTeamChanged();
  assert.ok(!x.sent.slice(k).some((m) => m.t === 'hello'));
});
