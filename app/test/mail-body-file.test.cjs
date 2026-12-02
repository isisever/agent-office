'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ATT = require('../src/mail/attach.js');
const G = require('../src/mail/guard.js');
const MST = require('../src/mail/store.js');

test('body_file: a long body is read from a file by the app and kept within its own cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-body-'));
  try {
    const long = 'row,value\n'.repeat(5000); // 50,000 characters
    const file = path.join(dir, 'body.txt');
    fs.writeFileSync(file, long);
    const r = ATT.readBodyFile(file, { home: dir });
    assert.equal(r.text, long);
    const form = { to: ['a@b.com'], subject: 's', body: r.text };
    assert.equal(G.checkDraft(form).error, 'too-large', 'the inline cap still applies without body_file');
    assert.equal(G.checkDraft(form, { bodyMax: G.DRAFT_BODY_FILE_MAX }).draft.body.length, long.length);
    const tooLong = { ...form, body: 'x'.repeat(G.DRAFT_BODY_FILE_MAX + 1) };
    assert.equal(G.checkDraft(tooLong, { bodyMax: G.DRAFT_BODY_FILE_MAX }).error, 'too-large');
    // refusals: relative path, missing file, binary content, secret file name
    assert.equal(ATT.readBodyFile('rel.txt', { home: dir }).error, 'attachment-path');
    assert.equal(ATT.readBodyFile(path.join(dir, 'none.txt'), { home: dir }).error, 'attachment-missing');
    fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.from([1, 0, 2]));
    assert.equal(ATT.readBodyFile(path.join(dir, 'b.bin'), { home: dir }).error, 'body-file');
    fs.writeFileSync(path.join(dir, '.env'), 'K=v');
    assert.equal(ATT.readBodyFile(path.join(dir, '.env'), { home: dir }).error, 'attachment-blocked');
    // a long draft stays editable by the person
    const acc = { id: 'a1', address: 'me@acme.com' };
    const added = MST.addDraft({ drafts: [] }, { account: acc, form, bodyMax: G.DRAFT_BODY_FILE_MAX, staff: { id: 's1', name: 'S' }, project: { id: 'p', name: 'P' } });
    assert.ok(!added.error);
    const edited = MST.editDraft(added.outbox, added.draft.id, { ...form, body: long + 'more' });
    assert.ok(!edited.error);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
