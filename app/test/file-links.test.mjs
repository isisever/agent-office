// Studio file links: the path detector and the open policy (src/file-links.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codePath, findPaths, splitPaths, policy, extOf, baseName, sizeText } from '../src/file-links.mjs';

const REPORT = "/Volumes/Extreme/Project Folder's/_Odoo ERP/Odoo _ erp.thinkone.com.tr/S00118_A101_Pentest_Teklif.pdf";

test('codePath: a whole inline code span keeps spaces and apostrophes', () => {
  assert.equal(codePath(REPORT), REPORT);
  assert.equal(codePath(`  ${REPORT} `), REPORT);
  assert.equal(codePath('~/Documents/My File.docx'), '~/Documents/My File.docx');
  assert.equal(codePath('C:\\Users\\Ada Lovelace\\Report final.xlsx'), 'C:\\Users\\Ada Lovelace\\Report final.xlsx');
  assert.equal(codePath('D:/Work/a b.csv'), 'D:/Work/a b.csv');
});
test('codePath: not paths', () => {
  for (const s of ['', '/', 'ls /tmp', 'relative/path.pdf', './a.pdf', 'https://example.com/a.pdf', '//host/share', 'a\n/b', 'C:', '~/']) assert.equal(codePath(s), null, s);
});
test('findPaths: plain text, trailing punctuation is not part of the path', () => {
  const t = 'Saved to /tmp/out/report.pdf. Also see ~/Desktop/a.png, and (C:\\Temp\\x.zip); done: /var/log/x.log!';
  assert.deepEqual(findPaths(t).map((f) => f.path), ['/tmp/out/report.pdf', '~/Desktop/a.png', 'C:\\Temp\\x.zip', '/var/log/x.log']);
  const [f] = findPaths(t);
  assert.equal(t.slice(f.start, f.end), '/tmp/out/report.pdf');
});
test('findPaths: quotes and a balanced bracket', () => {
  assert.deepEqual(findPaths('open "/tmp/a.pdf" now').map((f) => f.path), ['/tmp/a.pdf']);
  assert.deepEqual(findPaths("it's /tmp/a.pdf'").map((f) => f.path), ['/tmp/a.pdf']);
  assert.deepEqual(findPaths('/tmp/report (final).pdf').map((f) => f.path), ['/tmp/report']);
  assert.deepEqual(findPaths('(/tmp/dir/file(1))').map((f) => f.path), ['/tmp/dir/file(1)']);
});
test('findPaths: urls, words with a slash and bare roots are skipped', () => {
  assert.deepEqual(findPaths('see https://example.com/a/b.pdf and and/or the 3/4 split, C: drive, ~/ alone, / alone'), []);
  assert.deepEqual(findPaths('a //double'), []);
});
test('splitPaths keeps the text around a path', () => {
  assert.deepEqual(splitPaths('go /a/b.pdf, ok'), [{ text: 'go ' }, { path: '/a/b.pdf', text: '/a/b.pdf' }, { text: ', ok' }]);
  assert.deepEqual(splitPaths('no paths'), [{ text: 'no paths' }]);
});
test('extOf and baseName on posix and Windows paths', () => {
  assert.equal(extOf(REPORT), 'pdf');
  assert.equal(extOf('C:\\a\\B.XLSX'), 'xlsx');
  assert.equal(extOf('/a/.bashrc'), '');
  assert.equal(extOf('/a/Makefile'), '');
  assert.equal(baseName('/a/b/'), 'b');
  assert.equal(baseName('C:\\a\\b.pdf'), 'b.pdf');
});
test('policy: documents open and get a card', () => {
  for (const e of ['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'png', 'jpg', 'zip', 'md', 'html']) {
    assert.deepEqual(policy(`/a/f.${e}`, { kind: 'file' }), { open: true, reveal: true, card: true }, e);
  }
});
test('policy: executables and scripts are Finder-only, never a card', () => {
  for (const e of ['app', 'command', 'sh', 'exe', 'bat', 'cmd', 'msi', 'ps1', 'py', 'js', 'jar', 'scpt', 'pkg', 'dmg', 'lnk', 'workflow']) {
    assert.deepEqual(policy(`/a/f.${e}`, { kind: 'file' }), { open: false, reveal: true, card: false }, e);
  }
  assert.equal(policy('/Applications/Safari.app', { kind: 'dir' }).open, false);
  assert.equal(policy('/a/RUN.SH', { kind: 'file' }).open, false);
});
test('policy: extensionless or exec-bit files are Finder-only; plain folders and text files open', () => {
  assert.equal(policy('/a/tool', { kind: 'file' }).open, false);
  assert.equal(policy('/a/notes.txt', { kind: 'file', executable: true }).open, false);
  assert.equal(policy('/a/report.pdf', { kind: 'file', executable: true }).open, false);
  assert.equal(policy('/a/notes.txt', { kind: 'file' }).open, true);
  assert.deepEqual(policy('/a/folder', { kind: 'dir' }), { open: true, reveal: true, card: false });
});
test('sizeText', () => {
  assert.equal(sizeText(12), '12 B');
  assert.equal(sizeText(3500), '3.4 KB');
  assert.equal(sizeText(5 * 1024 * 1024), '5.0 MB');
  assert.equal(sizeText(-1), '');
});
