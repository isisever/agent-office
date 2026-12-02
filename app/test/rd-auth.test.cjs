'use strict';
// Authorization of remote desktop: sealed switch, pause/unpair/switch-off mid-session, and the control plane on two in-memory Links.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const C = require('../src/link-core.js');
const { Link } = require('../src/link.js');

const A = 'aa'.repeat(32), B = 'bb'.repeat(32), PH = 'cc'.repeat(32);
const SEC = (...ks) => Object.fromEntries(ks.map((k) => [k, 'ee'.repeat(32)]));

test('allowRemoteDesktop is sealed: devices.json alone cannot grant it, default is OFF', () => {
  const raw = [{ pub: B, name: 'Win', own: true, allowRemoteDesktop: true }];
  assert.equal(C.normalizeDevices(raw)[0].allowRemoteDesktop, false);                      // plain file: never trusted
  assert.equal(C.sealOwn(raw, [B], [], [])[0].allowRemoteDesktop, false);                   // own but not in the sealed rd set
  assert.equal(C.sealOwn(raw, [B], [], [B])[0].allowRemoteDesktop, true);
  assert.equal(C.sealOwn(raw, [], [], [B])[0].allowRemoteDesktop, false);                   // paused: the rd set alone is inert
  assert.deepEqual(C.rdKeys(C.sealOwn(raw, [B], [], [B])), [B]);
});
test('mayRemoteDesktop: paired + not paused + switch on; phones and unknown keys never', () => {
  const dev = C.sealOwn([{ pub: B, name: 'W', own: true }, { pub: PH, name: 'Phone', kind: 'controller', ctl: true }], [B, PH], [PH], [B, PH]);
  const sec = SEC(B, PH);
  assert.ok(C.mayRemoteDesktop(dev, sec, B));
  assert.ok(!C.mayRemoteDesktop(dev, sec, PH));                                              // phone controller
  assert.ok(!C.mayRemoteDesktop(dev, sec, 'dd'.repeat(32)));                                 // unknown key
  assert.ok(!C.mayRemoteDesktop(dev, {}, B));                                                // no stored secret
  assert.ok(!C.mayRemoteDesktop(dev.map((d) => (d.pub === B ? { ...d, own: false } : d)), sec, B));   // paused
  assert.ok(!C.mayRemoteDesktop(dev.map((d) => (d.pub === B ? { ...d, allowRemoteDesktop: false } : d)), sec, B));   // switch off
});

function pair(t) {
  const real = Link.prototype.ensureSwarm; Link.prototype.ensureSwarm = function () { return null; };
  t.after(() => { Link.prototype.ensureSwarm = real; });
  const mk = (pub, other, on) => {
    const l = new Link({ keyPair: { publicKey: Buffer.from(pub, 'hex'), secretKey: Buffer.alloc(64) }, name: pub.slice(0, 2), devices: [{ pub: other, name: 'peer', own: true }], secrets: SEC(other) });
    l.persist = () => {};
    l.devices = l.devices.map((d) => ({ ...d, own: true, allowRemoteDesktop: on }));
    l.peers.set(other, { caps: ['rd'], v: 3 });
    return l;
  };
  const host = mk(A, B, true), viewer = mk(B, A, false);   // host = A (controlled), viewer = B
  const wire = (from, to, fromPub) => { const e = new EventEmitter(); e.destroyed = false; e.write = (line) => { for (const m of String(line).trim().split('\n')) { const v = C.validateMessage(JSON.parse(m)); if (v) setImmediate(() => to.handleRd(to.conns.get(fromPub), { pub: fromPub }, v)); } return true; }; e.destroy = () => { e.destroyed = true; }; return e; };
  host.conns.set(B, wire(host, viewer, A));    // host writes -> viewer receives (from A)
  viewer.conns.set(A, wire(viewer, host, B));  // viewer writes -> host receives (from B)
  return { host, viewer };
}
const tick = () => new Promise((r) => setImmediate(() => setImmediate(r)));
const info = { server: 'ab'.repeat(32), token: 'cd'.repeat(32), os: 'darwin', displays: [{ id: '1', w: 1920, h: 1080, scale: 2, primary: true }] };

test('open -> accept -> end over the control plane, no prompt when the switch is on', async (t) => {
  const { host, viewer } = pair(t);
  host.on('rd-open', (e) => assert.ok(e.accept(info)));
  const r = await viewer.rdOpen(A, { view: { w: 1280, h: 720, dpr: 2 } });
  assert.ok(r.ok); assert.equal(r.accept.server, info.server); assert.equal(r.accept.displays[0].scale, 2);
  const ended = []; host.on('rd-end', (e) => ended.push(e.reason)); viewer.on('rd-end', (e) => ended.push(`v:${e.reason}`));
  viewer.rdEnd(r.id, 'user'); await tick();
  assert.deepEqual(ended.sort(), ['user', 'v:user']);
});
test('switch off -> rd-deny off; paused -> paused; unknown/phone -> not-allowed', async (t) => {
  const { host, viewer } = pair(t);
  host.on('rd-open', (e) => e.accept(info));
  host.devices = host.devices.map((d) => ({ ...d, allowRemoteDesktop: false }));
  assert.deepEqual(await viewer.rdOpen(A), { ok: false, reason: 'off' });
  host.devices = host.devices.map((d) => ({ ...d, own: false }));
  assert.deepEqual(await viewer.rdOpen(A), { ok: false, reason: 'paused' });
  host.devices = [];
  assert.deepEqual(await viewer.rdOpen(A), { ok: false, reason: 'not-allowed' });
});
test('busy: a second session is refused while one is live', async (t) => {
  const { host, viewer } = pair(t);
  host.on('rd-open', (e) => e.accept(info));
  assert.ok((await viewer.rdOpen(A)).ok);
  assert.deepEqual(await viewer.rdOpen(A), { ok: false, reason: 'busy' });
});
test('host-side denial reasons (permissions) reach the viewer', async (t) => {
  const { host, viewer } = pair(t);
  host.on('rd-open', (e) => e.deny('no-screen-permission'));
  assert.deepEqual(await viewer.rdOpen(A), { ok: false, reason: 'no-screen-permission' });
});
test('switch off, pause and unpair mid-session end it on both sides', async (t) => {
  for (const how of ['switch', 'pause', 'unpair']) {
    const { host, viewer } = pair(t);
    host.on('rd-open', (e) => e.accept(info));
    const hostEnd = []; const viewEnd = [];
    host.on('rd-end', (e) => hostEnd.push(e.reason)); viewer.on('rd-end', (e) => viewEnd.push(e.reason));
    const r = await viewer.rdOpen(A); assert.ok(r.ok);
    if (how === 'switch') host.setAllowRemoteDesktop(B, false);
    else if (how === 'pause') host.setOwn(B, false);
    else await host.remove(B).catch(() => {});
    await tick();
    assert.equal(hostEnd.length, 1, how); assert.ok(!host.rdStillAllowed(r.id));
    if (how !== 'unpair') assert.equal(viewEnd[0], 'revoked', how);   // the viewer is told; after unpair the link is gone
  }
});
test('an rd-accept for an id we never opened, or from another device, is ignored', async (t) => {
  const { viewer } = pair(t);
  viewer.handleRd(viewer.conns.get(A), { pub: A }, { t: 'rd-accept', id: 'zz', ...info });
  viewer.conns.set(A, { destroyed: false, write() { return true; }, destroy() {} });   // a host that never answers
  const p = viewer.rdOpen(A, { timeoutMs: 50 });
  assert.deepEqual(await p, { ok: false, reason: 'timeout' });
});
