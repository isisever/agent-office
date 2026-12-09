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
  assert.match(src, /label\), stateLine, el\('div', \{ class: 'st-set-actions' \}, enable\)/);
});

test('the restore machine selector opens on the machine whose list is shown', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../renderer/icloud-backup.js', import.meta.url), 'utf8');
  assert.match(src, /const picker = h\('select'[\s\S]{0,400}?\n\s*picker\.value = current;/);
});
