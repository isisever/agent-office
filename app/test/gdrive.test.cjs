const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const G = require('../src/gdrive.js');
const CB = require('../src/cloud-backup.js');

/** Mock fs.promises over a tree: { '/abs/dir': ['child', ['dirChild']...] } where names ending "/" are directories. */
function mockFs(tree, { hang = [] } = {}) {
  const ent = (n) => { const dir = n.endsWith('/'); return { name: dir ? n.slice(0, -1) : n, isDirectory: () => dir, isSymbolicLink: () => false }; };
  return {
    readdir: async (d) => { if (hang.includes(d)) return new Promise(() => {}); if (!(d in tree)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return tree[d].map(ent); },
    stat: async (d) => { if (!(d in tree)) throw new Error('ENOENT'); return { isDirectory: () => true }; },
  };
}

test('macOS: several accounts, localized My Drive via marker heuristic', async () => {
  const cs = '/h/Library/CloudStorage';
  const fsp = mockFs({
    [cs]: ['GoogleDrive-b@x.com/', 'GoogleDrive-a@x.com/', 'iCloud/'],
    [`${cs}/GoogleDrive-a@x.com`]: ['My Drive/', 'Shared drives/'],
    [`${cs}/GoogleDrive-b@x.com`]: ['Il mio Drive/', '.shortcut-targets-by-id/', 'Computers/'],
  });
  const d = await G.detectDrives({ platform: 'darwin', home: '/h', fsp });
  assert.deepEqual(d.map((x) => x.account), ['a@x.com', 'b@x.com']);
  assert.equal(d[0].backups, path.join(cs, 'GoogleDrive-a@x.com', 'My Drive', 'Agent Office', 'backups'));
});

test('unknown localized name needs the .shortcut-targets-by-id sibling', async () => {
  const cs = '/h/Library/CloudStorage';
  const withMarker = mockFs({ [cs]: ['GoogleDrive-a/'], [`${cs}/GoogleDrive-a`]: ['Mitt Dysk/', '.shortcut-targets-by-id/'] });
  assert.equal((await G.detectDrives({ platform: 'darwin', home: '/h', fsp: withMarker })).length, 1);
  const noMarker = mockFs({ [cs]: ['GoogleDrive-a/'], [`${cs}/GoogleDrive-a`]: ['Mitt Dysk/'] });
  assert.equal((await G.detectDrives({ platform: 'darwin', home: '/h', fsp: noMarker })).length, 0);
});

test('legacy ~/Google Drive and not installed', async () => {
  const legacy = mockFs({ '/h/Google Drive': ['My Drive/'] });
  assert.equal((await G.detectDrives({ platform: 'darwin', home: '/h', fsp: legacy }))[0].myDrive, '/h/Google Drive/My Drive');
  const none = await G.detectDrives({ platform: 'darwin', home: '/h', fsp: mockFs({}) });
  assert.deepEqual(none, []);
  assert.deepEqual(G.driveOptions(none), { installed: false, options: [], downloadUrl: 'https://www.google.com/drive/download/' });
});

test('Windows: drive letters scanned, G:\\My Drive found', async () => {
  const fsp = mockFs({ 'C:\\': ['Windows/'], 'G:\\': ['My Drive/', '.shortcut-targets-by-id/'] });
  const d = await G.detectDrives({ platform: 'win32', fsp, letters: ['C', 'G', 'H'] });
  assert.equal(d.length, 1);
  assert.equal(d[0].root, 'G:\\');
});

test('a hanging directory times out instead of blocking', async () => {
  const cs = '/h/Library/CloudStorage';
  const fsp = mockFs({ [cs]: ['GoogleDrive-a/'], [`${cs}/GoogleDrive-a`]: [] }, { hang: [`${cs}/GoogleDrive-a`] });
  const t0 = Date.now();
  assert.deepEqual(await G.detectDrives({ platform: 'darwin', home: '/h', fsp, timeoutMs: 50 }), []);
  assert.ok(Date.now() - t0 < 1500);
});

test('location selection: icloud by default, gdrive inside a Drive, else folder', async () => {
  const drives = [{ account: 'a', root: '/d', myDrive: '/d/My Drive', backups: '/d/My Drive/Agent Office/backups' }];
  assert.equal(G.providerFor('', drives).provider, 'icloud');
  assert.equal(G.providerFor('/d/My Drive/Agent Office/backups', drives).provider, 'gdrive');
  assert.equal(G.providerFor('/other', drives).provider, 'folder');
  assert.equal(G.pickDriveFolder('/d/My Drive/Agent Office/backups', drives), drives[0].backups);
  assert.equal(G.pickDriveFolder('/etc', drives), '');
});

test('a Drive folder resolves as a chosen (non-iCloud) backup root', () => {
  const r = CB.resolveBackupRoot({ home: '/nonexistent-home', folder: '/d/My Drive/Agent Office/backups', create: false });
  assert.equal(r.kind, 'chosen');
  assert.equal(r.icloud, false);
});

test('windows scan skips network drives and scans sequentially', async () => {
  const G = require('../src/gdrive.js');
  let live = 0; let peak = 0;
  const fsp = { readdir: async (d) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--; return d.startsWith('D') ? [{ name: 'My Drive', isDirectory: () => true }] : []; } };
  const seen = [];
  const spy = { readdir: (d, o) => { seen.push(d[0]); return fsp.readdir(d, o); } };
  const first = await G.detectDrives({ platform: 'win32', fsp: spy, refresh: true, driveTypes: async () => new Set(['Z']) });
  assert.equal(peak, 1);
  assert.ok(!seen.includes('Z'));
  assert.equal(first.length, 1);
  const calls = seen.length;
  assert.equal((await G.detectDrives({ platform: 'win32', fsp: spy, driveTypes: async () => new Set() })).length, 1);
  assert.equal(seen.length, calls, 'second call served from the session cache');
});

test('parseNetworkDrives skips network drives but keeps a Google Drive virtual drive', () => {
  const G = require('../src/gdrive.js');
  const out = G.parseNetworkDrives('Z:|Office share\r\nG:|Google Drive\r\nH:|google  drive (work)\nY:|\n');
  assert.deepEqual([...out].sort(), ['Y', 'Z']);
});

test('an empty Windows scan is not cached for the session', async () => {
  const G = require('../src/gdrive.js');
  let found = false;
  const fsp = { readdir: async (d) => (found && d.startsWith('D') ? [{ name: 'My Drive', isDirectory: () => true }] : []) };
  const o = { platform: 'win32', fsp, driveTypes: async () => new Set() };
  assert.equal((await G.detectDrives({ ...o, refresh: true })).length, 0);
  found = true;
  assert.equal((await G.detectDrives(o)).length, 1, 'the empty result was not cached');
});
