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

test('body_file: multi-byte UTF-8 up to the character cap, invalid UTF-8 refused, a swapped file or symlink refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-body2-'));
  try {
    const big = '\u00e7'.repeat(200000);   // 400 KB of bytes, exactly 200,000 characters
    fs.writeFileSync(path.join(dir, 'ok.txt'), big);
    assert.equal(ATT.readBodyFile(path.join(dir, 'ok.txt'), { home: dir }).text, big);
    const emoji = '\u{1F600}'.repeat(50000);   // 200 KB of bytes, 100,000 UTF-16 units
    fs.writeFileSync(path.join(dir, 'emoji.txt'), emoji);
    assert.equal(ATT.readBodyFile(path.join(dir, 'emoji.txt'), { home: dir }).text, emoji);
    fs.writeFileSync(path.join(dir, 'over.txt'), 'x'.repeat(200001));
    assert.equal(ATT.readBodyFile(path.join(dir, 'over.txt'), { home: dir }).error, 'body-file');
    fs.writeFileSync(path.join(dir, 'bad.txt'), Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x21]));
    assert.equal(ATT.readBodyFile(path.join(dir, 'bad.txt'), { home: dir }).error, 'body-file');
    // TOCTOU: the file is swapped for another between the check and the open
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'two');
    const realOpen = fs.openSync;
    const swapFs = { ...fs, openSync: (p, fl) => { fs.renameSync(path.join(dir, 'b.txt'), path.join(dir, 'a.txt')); return realOpen(p, fl); } };
    assert.equal(ATT.readBodyFile(path.join(dir, 'a.txt'), { home: dir, fsImpl: swapFs }).error, 'attachment-changed');
    // a symlink put in place after the check is not followed
    fs.writeFileSync(path.join(dir, 'c.txt'), 'three');
    fs.writeFileSync(path.join(dir, 'd.txt'), 'four');
    const linkFs = { ...fs, openSync: (p, fl) => { fs.unlinkSync(p); fs.symlinkSync(path.join(dir, 'd.txt'), p); return realOpen(p, fl); } };
    assert.notEqual(ATT.readBodyFile(path.join(dir, 'c.txt'), { home: dir, fsImpl: linkFs }).text, 'four');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
