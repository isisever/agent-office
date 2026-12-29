'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TF = require('../src/task-files.js');
const C = require('../src/link-core.js');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-tf-')));
const put = (dir, rel, body) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };

test('referenced files travel over the frames and land in the inbox with rewritten paths', () => {
  const home = tmp();
  const project = tmp();
  const a = put(home, 'docs/spec.md', 'x'.repeat(C.CHUNK * 2 + 5));
  const b = put(home, 'My Shots/shot one.png', 'png');
  const task = `Implement ${a}:12, then match ${b}. See "~/docs/spec.md" and https://example.com/a/b.`;
  const { files, notSent } = TF.collect(task, home);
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
  const { files, notSent } = TF.collect(`${key} ${big} ${gone}`, home);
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
