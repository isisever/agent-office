'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TF = require('../src/task-files.js');
const C = require('../src/link-core.js');
const PHM = require('../src/phone-machines.js');
const { Link } = require('../src/link.js');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-tf-')));
const put = (dir, rel, body) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };

test('referenced files travel over the frames and land in the inbox with rewritten paths', () => {
  const home = tmp();
  const project = tmp();
  const a = put(home, 'docs/spec.md', 'x'.repeat(C.CHUNK * 2 + 5));
  const b = put(home, 'My Shots/shot one.png', 'png');
  const task = `Implement ${a}:12, then match ${b}. See "~/docs/spec.md" and https://example.com/a/b.`;
  const { files, notSent } = TF.collect(task, { root: home }, home);
  assert.deepStrictEqual(notSent, []);
  assert.deepStrictEqual(files.map((f) => f.ref).sort(), [a, b, '~/docs/spec.md'].sort());
  const incoming = new TF.Incoming();
  files.forEach((file, n) => {
    for (const frame of TF.frames('id1', n, file, C.CHUNK)) {
      const line = C.encode(frame);
      assert.ok(line);
      incoming.add('pub', C.validateMessage(JSON.parse(String(line))));
    }
  });
  const got = TF.deliver(task, incoming.take('pub', 'id1'), project, 'id1');
  assert.deepStrictEqual(got.failed, []);
  assert.ok(!got.text.includes(home));
  assert.ok(got.text.includes('https://example.com/a/b'));
  const inbox = path.join(project, '.agent-office', 'inbox');
  assert.strictEqual(fs.readFileSync(path.join(inbox, 'id1', 'shot one.png'), 'utf8'), 'png');
  assert.strictEqual(fs.readFileSync(path.join(inbox, '.gitignore'), 'utf8'), '*\n');
});

test('what cannot be sent is listed, and credential files stay behind', () => {
  const home = tmp();
  const key = put(home, '.ssh/id_rsa', 'k');
  const big = put(home, 'big.bin', Buffer.alloc(TF.MAX_FILE + 1));
  const gone = path.join(home, 'gone.txt');
  const { files, notSent } = TF.collect(`${key} ${big} ${gone}`, { root: home }, home);
  assert.strictEqual(files.length, 0);
  assert.deepStrictEqual(notSent.map((x) => x.reason), ['credential file', 'too large', 'not found']);
  assert.match(TF.withNote('task', notSent, C.MAX_COMMAND), /not transferred/);
});

test('an incomplete file is reported, never written', () => {
  const incoming = new TF.Incoming();
  incoming.add('pub', { id: 'i', n: 0, name: '../../evil', ref: '/x/evil', data: 'YWJj' });
  const project = tmp();
  const got = TF.deliver('read /x/evil', incoming.take('pub', 'i'), project, 'i');
  assert.deepStrictEqual(got.failed, ['evil']);
  assert.match(got.text, /did not arrive/);
});

test('only the project and the attachment folders are read; secrets inside the project stay', () => {
  const home = tmp();
  const root = path.join(home, 'proj');
  const attach = path.join(home, 'chat-images');
  const ok = put(root, '.agent-office/notes.md', 'n');
  const shot = put(attach, 'a.png', 'p');
  const outside = put(home, 'other/secret.txt', 's');
  const inside = ['.env', '.env.local', 'a.pem', 'b.key', 'id_rsa', '.npmrc', '.pgpass', '.git/config', '.config/x.json'].map((r) => put(root, r, 'x'));
  const link = path.join(root, 'link.txt');
  fs.symlinkSync(outside, link);
  const dots = `${root}/../other/secret.txt`;
  const { files, notSent } = TF.collect([ok, shot, outside, link, dots, ...inside].join(' '), { root, allow: [attach] }, home);
  assert.deepStrictEqual(files.map((f) => f.ref).sort(), [ok, shot].sort());
  assert.strictEqual(notSent.length, 3 + inside.length);
  assert.strictEqual(notSent.filter((x) => x.reason === 'outside project').length, 3);
});

const file = (ref, name = 'f.txt') => ({ ref, name, data: Buffer.from('x') });

test('unsafe ids, names and symlinked folders never write outside the inbox', () => {
  for (const id of ['..', '../x', 'a/b', '.']) {
    const project = tmp();
    assert.strictEqual(TF.deliver('/x/f.txt', [file('/x/f.txt')], project, id).failed.length, 1);
  }
  const project = tmp();
  TF.deliver('/x/f', [file('/x/f', '../../up.txt')], project, 'id');
  assert.ok(fs.existsSync(path.join(project, '.agent-office', 'inbox', 'id', 'up.txt')));
  for (const rel of ['.agent-office', '.agent-office/inbox', '.agent-office/inbox/id']) {
    const p = tmp();
    const elsewhere = tmp();
    fs.mkdirSync(path.dirname(path.join(p, rel)), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(p, rel));
    assert.strictEqual(TF.deliver('/x/f.txt', [file('/x/f.txt')], p, 'id').failed.length, 1);
    assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
  }
});

test('only whole path tokens of arrived files are rewritten', () => {
  const project = tmp();
  const got = TF.deliver('a /x/a.md, (/x/a.md) `/x/a.md:3` /x/a.md.bak /y/x/a.md /x/gone', [file('/x/a.md', 'a.md'), { ref: '/x/gone', name: 'gone', data: null }], project, 'id');
  const dest = path.join(project, '.agent-office', 'inbox', 'id', 'a.md');
  assert.ok(got.text.startsWith(`a ${dest}, (${dest}) \`${dest}:3\` /x/a.md.bak /y/x/a.md /x/gone`));
});

const written = (rec, text, caps) => {
  const out = [];
  Link.prototype.writeCmd.call({ peerHas: (_p, c) => caps.includes(c), write: (_c, m) => out.push(m) }, {}, rec, text);
  return out;
};

test('a peer without the cap gets the note only; a phone task reads no file', () => {
  const root = tmp();
  const f = put(root, 'a.txt', 'a');
  const rec = { id: 'i', pub: 'p', project: 'x', report: true, filesFrom: { root, allow: [] } };
  const old = written(rec, `read ${f}`, []);
  assert.deepStrictEqual(old.map((m) => m.t), ['cmd']);
  assert.match(old[0].text, /needs an app update/);
  assert.deepStrictEqual(written(rec, `read ${f}`, ['task-files']).map((m) => m.t), ['cmd-file', 'cmd']);
  let opts;
  const l = { devices: [{ pub: 'm' }], conns: new Map([['m', 1]]), remotes: new Map([['m', { snap: { projects: [{ id: 'x', name: 'x' }] } }]]) };
  PHM.sendToMachine({ link: () => l, redact: (s) => s, dispatchRemote: (_m, _p, _t, o) => { opts = o; return { id: 'i', status: 'sent' }; }, record: () => {} }, { machine: 'm', project: 'x', text: `read ${f}` });
  assert.strictEqual(opts.filesFrom, undefined);
  assert.deepStrictEqual(written({ ...rec, filesFrom: undefined }, `read ${f}`, ['task-files']).map((m) => m.t), ['cmd']);
});

test('dot files and key store extensions are refused, inside and outside the attachment folders', () => {
  const home = tmp();
  const root = path.join(home, 'proj');
  const attach = path.join(home, 'chat-images');
  const names = ['.secret', '.htpasswd', 'a.p12', 'b.PFX', 'c.tfstate', 'd.tfstate.backup', 'e.keystore', 'f.JKS'];
  const refs = [...names.map((r) => put(root, r, 'x')), put(attach, '.hidden', 'x'), put(attach, 'g.p12', 'x')];
  const ok = put(root, '.agent-office/.draft', 'n');
  const { files, notSent } = TF.collect([ok, ...refs].join(' '), { root, allow: [attach] }, home);
  assert.deepStrictEqual(files.map((f) => f.ref), [ok]);
  assert.strictEqual(notSent.length, refs.length);
});
