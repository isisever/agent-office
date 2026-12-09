// Source-level checks for the 1.2.25 review fixes that need Electron at runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const handler = (src, name, len = 900) => src.slice(src.indexOf(`'${name}'`), src.indexOf(`'${name}'`) + len);

test('icloud:useGdrive awaits cloudLocation and does not use mkdirSync', () => {
  const h = handler(rd('../main.js'), 'icloud:useGdrive', 1200).split("ipcMain.handle('icloud:openGdriveDownload'")[0];
  assert.match(h, /location: await cloudLocation\(\)/);
  assert.doesNotMatch(h, /mkdirSync/);
  assert.match(h, /fs\.promises\.mkdir/);
});
test('icloud:useGdrive refuses a folder inside a project before creating anything', () => {
  const h = handler(rd('../main.js'), 'icloud:useGdrive', 1200);
  const guard = h.indexOf("projectHoldingBackup(dir, state.projects)");
  assert.ok(guard > 0 && guard < h.indexOf('mkdir'), 'guard runs before mkdir');
  assert.match(h, /code: 'folder-in-project'/);
});
test('the Drive button catches errors, shows a message and refreshes', () => {
  const src = rd('../renderer/icloud-backup.js');
  const i = src.indexOf('api.useGdrive(o.folder)');
  const seg = src.slice(i - 80, i + 500);
  assert.match(seg, /try \{/);
  assert.match(seg, /catch \(err\)[\s\S]*status\.textContent[\s\S]*await refresh\(\)/);
});
test('restore dialog shows one machine at a time and the count follows that machine', () => {
  const src = rd('../renderer/icloud-backup.js');
  assert.match(src, /ordered\.find\(\(b\) => !b\.self\)/);   // default: most recent machine that is not this one
  assert.match(src, /function drawMachine\(\) \{\s*rows\.length = 0;/);   // rows are rebuilt for the selected machine only
  assert.match(src, /const machine = current;/);   // what is restored is exactly what is listed
  assert.doesNotMatch(src, /chosen\[0\]\?\.machine/);
  assert.match(src, /box\.checked = !incomplete;/);   // preselected
});
test('staff rows get no Change folder item and projects:relink refuses staff projects', () => {
  assert.match(rd('../renderer/studio.js'), /hooks\.changeFolder && !g\.staffOwner/);
  const h = handler(rd('../main.js'), 'projects:relink', 600);
  assert.ok(h.indexOf('p.staffOwner') > 0 && h.indexOf('p.staffOwner') < h.indexOf('pickFolder'));
});
test('Away mode row is stacked: label, status, controls', () => {
  const src = rd('../renderer/away-ui.js');
  assert.match(src, /flex-direction:column/);
  assert.match(src, /label\), el\('div', \{ class: 'st-set-desc' \}, t\('settings\.desc\.away'\)\), stateLine, el\('div', \{ class: 'st-set-actions' \}, enable\)/);
});

test('the restore machine selector opens on the machine whose list is shown', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../renderer/icloud-backup.js', import.meta.url), 'utf8');
  assert.match(src, /const picker = h\('select'[\s\S]{0,400}?\n\s*picker\.value = current;/);
});

// --- restore watcher fixes (cancel state, second restore, UI state)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const req = createRequire(import.meta.url);
const CB = req('../src/cloud-backup.js');

function watchFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rw1225-'));
  const dir = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Agent Office', 'backups', 'm1');
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'rw1225src-'));
  fs.writeFileSync(path.join(src, 'a.txt'), 'x');
  const file = path.join(dir, 'files', 'p0.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', file, '-C', src, '.']);
  const fsize = fs.statSync(file).size;
  fs.renameSync(file, path.join(dir, 'p0.hidden'));   // not downloaded yet: the restore waits
  fs.writeFileSync(path.join(dir, 'backup.json'), JSON.stringify({ format: CB.FORMAT, machine: 'm1', at: 1, settings: {}, accounts: [], projects: [{ id: 'p0', name: 'P0', folderName: 'P0', dir: '/old/P0', hasFiles: true, complete: true, fsize }] }));
  return { home };
}
const brctlExec = (c, a, o) => (c === 'brctl' ? Promise.resolve({ stdout: '' }) : new Promise((res, rej) => req('node:child_process').execFile(c, a, o, (e, stdout) => (e ? rej(e) : res({ stdout })))));

test('cancelling a waiting restore clears the watch state even with items left', async () => {
  const f = watchFixture();
  const seen = [];
  const run = await CB.restore({ home: f.home, machine: 'm1', ids: ['p0'], baseDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rw1225b-')), exec: brctlExec, timeoutMs: 100, itemWaitMs: 20, pollMs: 30, backgroundMs: 60000, onWatch: (w) => seen.push(w) });
  assert.ok(CB.watchInfo(), 'a watch is active while the item waits');
  CB.cancelWait();
  const r = await run.watchDone;
  assert.equal(r.results[0].status, 'waiting-icloud');   // the item is still left
  assert.equal(CB.watchInfo(), null);
  assert.equal(seen.at(-1), null, 'onWatch(null) lets main drop restore-watch.json');
});

test('a new restore is refused while a watch is active, and the watch pass stays out of the job view', async () => {
  const f = watchFixture();
  const opts = { home: f.home, machine: 'm1', ids: ['p0'], baseDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rw1225c-')), exec: brctlExec, timeoutMs: 100, itemWaitMs: 20, pollMs: 30, backgroundMs: 60000 };
  const run = await CB.restore(opts);
  const events = [];
  CB.onJob((j) => events.push(j));
  await assert.rejects(CB.restore(opts), (e) => e.code === 'restore-watching');
  await new Promise((r) => setTimeout(r, 150));   // several watcher passes
  CB.onJob(null);
  assert.deepEqual(events.filter((j) => j && j.running), [], 'a watcher pass emits no running job event');
  const j = CB.currentJob();
  assert.ok(!j || !j.running, 'a watcher pass is not shown as a running job');
  CB.cancelWait();
  await run.watchDone;
});

test('main exposes watching in the job reply and events; the renderer shows cancel and the error', () => {
  const main = rd('../main.js');
  assert.match(main, /icloud:job', \(e\) => \(fromWin\(e\) \? \{ ok: true, job: CLOUD_BACKUP\.currentJob\(\), watching: restoreWatchView\(\)/);
  assert.match(main, /send\('icloud:job', jobPayload\(/);
  assert.match(main, /CLOUD_BACKUP\.watchInfo\(\)\) return \{ ok: false, code: 'restore-watching' \}/);
  const ui = rd('../renderer/icloud-backup.js');
  assert.match(ui, /cancelBtn\.hidden = !\(\(running && job\.kind === 'restore'\) \|\| watching\)/);
  assert.match(ui, /restore-watching/);
  for (const l of ['en', 'tr']) { const j = JSON.parse(readFileSync(new URL(`../locales/${l}.json`, import.meta.url), 'utf8')); assert.ok(j.icloud.restoreWatching && j.icloud.watchingWait); }
});
