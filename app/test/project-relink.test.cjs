const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../src/project-relink.js');

const state = { projects: [{ id: 'a', dir: '/w/PII', name: 'PII' }, { id: 'b', dir: '/w/Other', name: 'Other' }], activeId: 'a' };
const yes = { exists: () => true, isDir: () => true, realpath: (d) => d };

test('validateNewDir accepts a free existing folder', () => {
  assert.deepStrictEqual(R.validateNewDir(state, 'a', '/w/DLP', yes), { ok: true, dir: '/w/DLP' });
});
test('validateNewDir rejects missing, non-directory, same and used folders', () => {
  assert.strictEqual(R.validateNewDir(state, 'a', '/w/DLP', { ...yes, exists: () => false }).error, 'missing');
  assert.strictEqual(R.validateNewDir(state, 'a', '/w/f.txt', { ...yes, isDir: () => false }).error, 'notDir');
  assert.strictEqual(R.validateNewDir(state, 'a', '/w/PII', yes).error, 'sameDir');
  assert.strictEqual(R.validateNewDir(state, 'a', '/w/other', yes).error, 'used');
  assert.strictEqual(R.validateNewDir(state, 'a', '/w/Link', { ...yes, realpath: () => '/w/Other' }).error, 'used');
  assert.strictEqual(R.validateNewDir(state, 'zz', '/w/DLP', yes).error, 'invalid');
  assert.strictEqual(R.validateNewDir(state, 'a', '', yes).error, 'invalid');
});
test('relinkProject changes only the dir', () => {
  const next = R.relinkProject(state, 'a', '/w/DLP');
  assert.deepStrictEqual(next.projects[0], { id: 'a', dir: '/w/DLP', name: 'PII' });
  assert.strictEqual(next.projects[1], state.projects[1]);
  assert.strictEqual(R.relinkProject(state, 'nope', '/x'), state);
});
test('historyCopies maps encoded folders and keeps existing targets (merge)', () => {
  const seen = new Set(['/c/projects/-w-PII']);
  const exists = (p) => seen.has(p);
  assert.deepStrictEqual(R.historyCopies(['/c'], '/w/PII', '/w/DLP', exists), [{ from: '/c/projects/-w-PII', to: '/c/projects/-w-DLP' }]);
  seen.add('/c/projects/-w-DLP');
  assert.deepStrictEqual(R.historyCopies(['/c'], '/w/PII', '/w/DLP', exists), [{ from: '/c/projects/-w-PII', to: '/c/projects/-w-DLP' }]);
  assert.deepStrictEqual(R.historyCopies(['/c'], '/w/PII', '/w/PII', exists), []);
});
test('copyHistory copies without deleting the old folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relink-'));
  const from = path.join(root, 'projects', '-w-PII'), to = path.join(root, 'projects', '-w-DLP');
  fs.mkdirSync(from, { recursive: true });
  fs.writeFileSync(path.join(from, 's.jsonl'), 'x');
  const copies = R.historyCopies([root], '/w/PII', '/w/DLP');
  assert.strictEqual(R.copyHistory(copies), 1);
  assert.strictEqual(fs.readFileSync(path.join(to, 's.jsonl'), 'utf8'), 'x');
  assert.ok(fs.existsSync(path.join(from, 's.jsonl')));
  fs.rmSync(root, { recursive: true, force: true });
});
test('history is merged into an existing target without overwriting its files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relink-'));
  const from = path.join(root, 'projects', '-w-PII'), to = path.join(root, 'projects', '-w-DLP');
  fs.mkdirSync(from, { recursive: true }); fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(from, 's1.jsonl'), 'old'); fs.writeFileSync(path.join(from, 'shared.jsonl'), 'from');
  fs.writeFileSync(path.join(to, 'shared.jsonl'), 'keep');
  try {
    assert.strictEqual(R.copyHistory(R.historyCopies([root], '/w/PII', '/w/DLP')), 1);
    assert.strictEqual(fs.readFileSync(path.join(to, 's1.jsonl'), 'utf8'), 'old');
    assert.strictEqual(fs.readFileSync(path.join(to, 'shared.jsonl'), 'utf8'), 'keep');
    assert.ok(fs.existsSync(path.join(from, 's1.jsonl')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('hasRunningTerminal matches the main tab and extra tabs of that project only', () => {
  assert.strictEqual(R.hasRunningTerminal(['a'], 'a'), true);
  assert.strictEqual(R.hasRunningTerminal(['b', 'a:2'], 'a'), true);
  assert.strictEqual(R.hasRunningTerminal(['ab', 'b:1'], 'a'), false);
  assert.strictEqual(R.hasRunningTerminal([], 'a'), false);
});
test('main.js relink handler re-checks running terminals after the folder picker returns', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf("ipcMain.handle('projects:relink'"));
  const pick = body.indexOf('await pickFolder()');
  assert.ok(pick > 0);
  assert.ok(body.indexOf('PRL.hasRunningTerminal', pick) > pick, 'terminal check must run again after pickFolder()');
  assert.ok(body.indexOf('PRL.hasRunningTerminal') < pick, 'the early check stays before the picker');
});
