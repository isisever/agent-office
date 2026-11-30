'use strict';
// Files a phone attaches to a ctl-send: wire validation, limits, and the saved files the message points at.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PA = require('../src/phone-attach.js');
const W = require('../src/link-wire.js');

const b64 = (s) => Buffer.from(s).toString('base64');

test('safeName strips folders, spaces and leading dots', () => {
  assert.equal(PA.safeName('../../etc/pass wd.txt'), 'pass_wd.txt');
  assert.equal(PA.safeName('.hidden'), 'hidden');
  assert.equal(PA.safeName(''), 'file');
});

test('cleanAttachments enforces count, base64 shape and total size', () => {
  assert.equal(PA.cleanAttachments([]), null);
  assert.equal(PA.cleanAttachments('x'), null);
  assert.equal(PA.cleanAttachments([{ name: 'a', data: 'not base64!' }]), null);
  assert.equal(PA.cleanAttachments(Array(PA.ATTACH_MAX_COUNT + 1).fill({ name: 'a', data: b64('x') })), null);
  assert.equal(PA.cleanAttachments([{ name: 'a', data: 'A'.repeat(PA.ATTACH_MAX_B64 + 4) }]), null);
  assert.deepEqual(PA.cleanAttachments([{ name: 'n.txt', data: b64('hi') }]), [{ name: 'n.txt', data: b64('hi') }]);
});

test('saveAttachments writes private files with the content and returns their paths', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-attach-')), 'out');
  const paths = PA.saveAttachments(dir, [{ name: 'note.txt', data: b64('hello') }, { name: '../x.png', data: b64('png') }]);
  assert.equal(paths.length, 2);
  assert.ok(paths.every((p) => path.dirname(p) === dir));
  assert.equal(fs.readFileSync(paths[0], 'utf8'), 'hello');
  assert.equal(fs.statSync(paths[0]).mode & 0o777, 0o600);
  assert.equal(PA.saveAttachments(dir, [{ name: 'a', data: '***' }]), null);
});

test('ctl-send keeps attachments on the wire and bad-attachment is an ack reason', () => {
  const m = { t: 'ctl-send', id: 'a1', project: 'p1', text: 'see file', attachments: [{ name: 'a.txt', data: b64('x') }] };
  assert.deepEqual(W.validateCtl(m).attachments || JSON.parse(W.validateCtl(m)).attachments, m.attachments);
  assert.ok(W.CTL_ACK_REASONS.includes('bad-attachment'));
});
