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

const names = (items) => items.map((i) => i.name).sort();
const collected = () => {
  const home = '/h', cwd = '/p';
  const files = { [path.join(home, '.claude.json')]: { mcpServers: { user: http }, projects: { [cwd]: { mcpServers: { erp: http } } } }, [path.join(cwd, '.mcp.json')]: { mcpServers: { repo: http } } };
  const appServers = [
    { id: 'm-1', name: 'office', type: 'http', url: 'https://o.example.com/mcp', scope: 'p1' },
    { id: 'm-2', name: 'every', type: 'http', url: 'https://a.example.com/mcp', scope: 'all' },
    { id: 'm-3', name: 'other', type: 'http', url: 'https://b.example.com/mcp', scope: 'p2' },
  ];
  return M.collect({ account: null, home, cwd, appServers, projectId: 'p1', tokenOf: (id) => `fake-${id}`, read: (f) => files[f] || null });
};

test('default choice: project-local and applying office servers; user-scope ones are unchecked', () => {
  const { items } = collected();
  assert.deepStrictEqual(names(items), ['erp', 'every', 'office', 'user']);
  assert.deepStrictEqual(names(M.pick(items)), ['erp', 'every', 'office']);
  assert.deepStrictEqual(names(M.pick(items, ['user'])), ['user']);
});

test('an older peer gets no server checkboxes', () => {
  const { items } = collected();
  assert.strictEqual(M.confirmMode(items, false), 'old');
  assert.strictEqual(M.confirmMode(items, true), 'pick');
  assert.strictEqual(M.confirmMode([], false), 'none');
});

test('an office server round-trips into the receiving store and no config file', () => {
  const sent = M.payload(M.pick(collected().items));
  assert.deepStrictEqual(Object.keys(sent.servers), ['erp']);
  const msg = C.validateMessage({ t: 'ho-mcp', id: 'a'.repeat(16), ...JSON.parse(JSON.stringify(sent)) });
  const store = new Map(), forms = [];
  const r = M.registerOffice({ list: msg.office, projectId: 'q1', add: (form, token) => { forms.push(form); store.set(form.name, token); return { ok: true }; } });
  assert.deepStrictEqual(r, { added: ['office', 'every'], kept: [] });
  assert.strictEqual(store.get('office'), 'fake-m-1');
  assert.deepStrictEqual(forms, [{ name: 'office', type: 'http', url: 'https://o.example.com/mcp', scope: 'q1' }, { name: 'every', type: 'http', url: 'https://a.example.com/mcp', scope: 'q1' }]);
  const dir = tmp(), file = path.join(dir, 'c.json');
  M.merge({ file, keys: ['projects', '/q', 'mcpServers'], servers: msg.servers, ledgerFile: path.join(dir, 'l.json') });
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /fake-m-1/);
});

test('Windows project keys match across slashes and case, and keep the file\'s style', () => {
  const config = { projects: { 'C:/Work/App': { mcpServers: { erp: http } } } };
  assert.strictEqual(M.projectKey(config, 'c:\\work\\app', 'win32'), 'C:/Work/App');
  assert.strictEqual(M.projectKey(config, 'C:\\Work\\New', 'win32'), 'C:/Work/New');
  assert.strictEqual(M.projectKey({ projects: { 'C:\\a': {} } }, 'C:/b', 'win32'), 'C:\\b');
  assert.strictEqual(M.projectKey({}, 'C:\\b', 'win32'), 'C:\\b');
  assert.strictEqual(M.projectKey(config, '/work/app', 'linux'), '/work/app');
  assert.ok(M.aliased(() => config, 'c:\\work\\app', 'win32')('x').projects['c:\\work\\app'].mcpServers.erp);
  const dir = tmp(), file = path.join(dir, 'c.json');
  fs.writeFileSync(file, JSON.stringify(config));
  M.merge({ file, keys: ['projects', 'c:\\work\\app', 'mcpServers'], servers: { two: http }, ledgerFile: path.join(dir, 'l.json'), platform: 'win32' });
  const written = JSON.parse(fs.readFileSync(file, 'utf8')).projects;
  assert.deepStrictEqual(Object.keys(written), ['C:/Work/App']);
  assert.deepStrictEqual(Object.keys(written['C:/Work/App'].mcpServers), ['erp', 'two']);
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
  assert.deepStrictEqual(C.validateMessage({ t: 'ho-answer', id, ok: true, mcp: true, pick: ['erp', ''] }).pick, ['erp']);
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
  const r = M.fit(Object.entries(all).map(([name, config]) => ({ name, config, source: 'local' })));
  assert.ok(r.tooLarge.length > 0);
  assert.strictEqual(r.items.length + r.tooLarge.length, 12);
  assert.ok(Buffer.byteLength(JSON.stringify({ t: 'ho-mcp', id: 'x'.repeat(64), ...M.payload(r.items) })) < 64 * 1024);
});

test('the receiver drops servers that were not offered or not left checked', () => {
  const { Link } = require('../src/link.js');
  const C = require('../src/link-core.js');
  const hin = { pub: 'peer', stage: 'receiving', wantMcp: true, mcpAllow: ['a', 'off', 'extra'], offer: { mcp: { names: ['a', 'b', 'off'] } } };
  const link = Object.assign(Object.create(Link.prototype), { devices: [], secrets: {}, handoffsIn: new Map([['h1', hin]]) });
  const { trusted, validateMessage } = C;
  Object.assign(C, { trusted: () => ({ pub: 'peer' }), validateMessage: (m) => m });
  try {
    link.handle(null, { pub: 'peer' }, { t: 'ho-mcp', id: 'h1', servers: { a: {}, b: {}, extra: {} }, office: [{ name: 'off' }, { name: 'b' }, { name: 'extra' }, null] });
  } finally { Object.assign(C, { trusted, validateMessage }); }
  assert.deepStrictEqual(hin.mcp, { servers: { a: {} }, office: [{ name: 'off' }] });
});
