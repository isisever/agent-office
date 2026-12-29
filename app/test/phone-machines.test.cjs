'use strict';
const test = require('node:test');
const assert = require('node:assert');
const PM = require('../src/phone-machines.js');
const W = require('../src/link-wire.js');

const PUB = 'a'.repeat(64);
const project = (i) => ({ id: `p${i}`, name: `n${i}`.padEnd(70, 'x'), engine: 'claude', state: 'running', status: 'idle', cwd: '/secret' });

test('machine rows are whitelisted and fit one frame', () => {
  const rows = PM.cleanMachines([{ id: PUB, machine: 'Studio', online: true, projects: [project(1)], extra: 1 }, { id: 'bad' }]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].name, 'Studio');
  assert.ok(!('cwd' in rows[0].projects[0]) && !('extra' in rows[0]));
  const big = Array.from({ length: 8 }, () => ({ id: PUB, name: 'm', projects: Array.from({ length: 60 }, (_, i) => project(i)) }));
  const line = W.encode(W.validateCtl({ t: 'ctl-machines', id: 'm1', machines: big }));
  assert.ok(line);
  assert.ok(PM.cleanMachines(big).some((m) => m.truncated));
});

test('the wire accepts a machine send only with a device key', () => {
  assert.ok(W.validateCtl({ t: 'ctl-machine-send', id: 'a', machine: PUB, project: 'p1', text: 'go' }));
  assert.strictEqual(W.validateCtl({ t: 'ctl-machine-send', id: 'a', machine: 'x', project: 'p1', text: 'go' }), null);
  assert.ok(W.CTL_CAPS.includes('machines'));
});

test('a phone task goes over the desktop dispatch', () => {
  const sent = [];
  const recorded = [];
  const link = { devices: [{ pub: PUB }], conns: new Map([[PUB, {}]]), remotes: new Map([[PUB, { snap: { projects: [{ id: 'p1', name: 'Web' }] } }]]) };
  const deps = { link: () => link, redact: (s) => s.replace('secret', '***'), record: (r) => recorded.push(r.id),
    dispatchRemote: (...a) => { sent.push(a); return { id: 't1', status: 'sent' }; } };
  const send = (o) => PM.sendToMachine(deps, { machine: PUB, project: 'p1', text: 'fix secret', ...o });
  assert.deepStrictEqual(send({}), { status: 'sent' });
  assert.deepStrictEqual(sent[0], [PUB, 'p1', 'fix ***', { projectName: 'Web' }]);
  assert.deepStrictEqual(recorded, ['t1']);
  assert.strictEqual(send({ project: 'nope' }).reason, 'unknown-project');
  assert.strictEqual(send({ machine: 'b'.repeat(64) }).reason, 'unknown-machine');
  link.conns.clear();
  assert.strictEqual(send({}).reason, 'offline');
  assert.strictEqual(sent.length, 1);
});
