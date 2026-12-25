const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../src/handoff-mcp.js');
const C = require('../src/link-core.js');
const { createQueue } = require('../src/handoff-queue.js');

const TOKEN = 'Bearer fake-token-123';
const http = { type: 'http', url: 'https://erp.example.com/mcp', headers: { Authorization: TOKEN } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ho-mcp-'));

test('remote servers are kept; stdio and loopback ones are skipped by name', () => {
  const r = M.split({ erp: http, sse: { type: 'sse', url: 'https://a.example.com/sse' }, local: { command: '/usr/bin/x' }, lo: { url: 'http://localhost:1/mcp' } });
  assert.deepStrictEqual(Object.keys(r.servers), ['erp', 'sse']);
  assert.deepStrictEqual(r.skipped, ['local', 'lo']);
});

test('collect takes the local and user servers of the account, not .mcp.json ones', () => {
  const home = tmp(), cwd = path.join(home, 'proj');
  const files = { [path.join(home, '.claude.json')]: { mcpServers: { user: http }, projects: { [cwd]: { mcpServers: { erp: http } } } }, [path.join(cwd, '.mcp.json')]: { mcpServers: { repo: http } } };
  const r = M.collect({ account: null, home, cwd, read: (f) => files[f] || null });
  assert.deepStrictEqual(Object.keys(r.servers).sort(), ['erp', 'user']);
});

test('merge never clobbers a local entry, but updates one an earlier handoff wrote', () => {
  const dir = tmp(), file = path.join(dir, 'c.json'), ledgerFile = path.join(dir, 'ledger.json'), keys = ['projects', '/p', 'mcpServers'];
  const own = { type: 'http', url: 'https://mine.example.com' };
  fs.writeFileSync(file, JSON.stringify({ other: 1, projects: { '/p': { mcpServers: { mine: own } } } }));
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(M.merge({ file, keys, servers: { mine: http, erp: http }, ledgerFile }), { added: ['erp'], kept: ['mine'] });
  assert.deepStrictEqual(read().projects['/p'].mcpServers.mine, own);
  assert.strictEqual(read().other, 1);
  assert.ok(!fs.readFileSync(ledgerFile, 'utf8').includes('fake-token'), 'the ledger holds digests only');
  const next = { ...http, url: 'https://erp2.example.com/mcp' };
  assert.deepStrictEqual(M.merge({ file, keys, servers: { erp: next }, ledgerFile }).added, ['erp']);
  assert.strictEqual(read().projects['/p'].mcpServers.erp.url, next.url);
});

test('the offer carries names only; secrets travel in ho-mcp alone', () => {
  const id = 'abcdefgh12345678';
  const offer = C.validateMessage({ t: 'ho-offer', id, dir: '/p', name: 'p', engine: 'claude', git: { mode: 'bundle', wip: 'agent-office/handoff-12345678', base: 'a'.repeat(40), root: 'a'.repeat(40), branch: 'main', remote: '' }, pack: { size: 1, sha: 'a'.repeat(64) }, bundle: { size: 1, sha: 'a'.repeat(64) }, mcp: { names: ['erp'], skipped: ['local'], servers: { erp: http } } });
  assert.ok(offer);
  {
    assert.deepStrictEqual(offer.mcp, { names: ['erp'], skipped: ['local'] });
    assert.ok(!JSON.stringify(offer).includes('fake-token'));
  }
  assert.deepStrictEqual(C.validateMessage({ t: 'ho-mcp', id, servers: { erp: http, bad: { command: 'x' } } }).servers, { erp: http });
  assert.strictEqual(C.validateMessage({ t: 'ho-answer', id, ok: true, mcp: true }).mcp, true);
  const host = fs.readFileSync(path.join(__dirname, '..', 'src', 'link-host.js'), 'utf8');
  assert.ok(!/hlog\([^\n]*servers/.test(host), 'server configs are never logged');
});

test('a queued handoff fires when the session ends, survives a restart and can be cancelled', () => {
  const file = path.join(tmp(), 'q.json');
  let busy = true;
  const ran = [];
  const make = () => createQueue({ file, exists: () => true, busy: () => busy, online: () => true, run: (x) => ran.push(x.projectId), gone: () => {} });
  make().add({ projectId: 'a', deviceId: 'd', includeMcp: true });
  const q = make();
  q.tick(); q.tick();
  assert.deepStrictEqual(ran, []);
  busy = false;
  q.tick(); q.tick(); q.tick();
  assert.deepStrictEqual(ran, ['a']);
  assert.deepStrictEqual(make().list(), []);
  q.add({ projectId: 'b', deviceId: 'd' });
  assert.strictEqual(q.cancel('b'), true);
  q.tick(); q.tick();
  assert.deepStrictEqual(ran, ['a']);
});

test('servers that do not fit in one link message are left out by name', () => {
  const big = { ...http, headers: { Authorization: 'x'.repeat(8000) } };
  const all = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i}`, big]));
  const r = M.fit(all);
  assert.ok(r.tooLarge.length > 0);
  assert.strictEqual(Object.keys(r.servers).length + r.tooLarge.length, 12);
  assert.ok(Buffer.byteLength(JSON.stringify({ t: 'ho-mcp', id: 'x'.repeat(64), servers: r.servers })) < 64 * 1024);
});
