// Studio: "Delete" (tr "Sil") in the sidebar project right-click menu and the Office's native menu, wired to the existing
// projects:remove IPC behind the Office's confirm step (renderer/app.js removeProject).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const app = rd('../renderer/app.js');

test('Studio project menu has a Remove project item that calls the hook', () => {
  const src = rd('../renderer/studio.js');
  const menu = src.slice(src.indexOf('function projectMenu'), src.indexOf('async function sleepNow'));
  assert.match(menu, /t\('studio\.removeProject'\)/);
  assert.match(menu, /hooks\.removeProject/);
});

test('Office sidebar native menu has Delete, routed to the same confirm', () => {
  assert.match(rd('../main.js'), /T\('main\.deleteProject'\), click: \(\) => send\('projects:removeStart', p\.id\)/);
  assert.match(rd('../preload.js'), /onRemoveStart: listen\('projects:removeStart'\)/);
  assert.match(app, /onRemoveStart\?\.\(\(id\) => \{[^\n]*void removeProject\(p\)/);
});

test('the hook confirms first and only then calls projects:remove', () => {
  assert.match(app, /removeProject: async \(projectId\) => \{[^}]*await removeProject\(p\)/);
  const fn = app.slice(app.indexOf('async function removeProject(p)'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  const confirmAt = body.indexOf("confirm(t('app.removeProject'");
  const removeAt = body.indexOf('api.projects.remove(p.id)');
  assert.ok(confirmAt > -1 && removeAt > confirmAt, 'confirm precedes the IPC');
  assert.match(body, /if \(!confirm\([^\n]*\)\) return/); // cancel returns before the IPC
});

test('en and tr have the strings, and the confirm says the folder is not touched', () => {
  for (const f of ['en', 'tr']) {
    const j = JSON.parse(rd(`../locales/${f}.json`));
    assert.ok(j.studio.removeProject, f);
    assert.ok(j.main.deleteProject, f);
    assert.match(j.app.removeProject, /\{name\}/, f);
  }
  assert.match(JSON.parse(rd('../locales/en.json')).app.removeProject, /folder is not touched/);
});

test('main prunes pins and never deletes the project folder on projects:remove', () => {
  const main = rd('../main.js');
  const h = main.slice(main.indexOf("ipcMain.handle('projects:remove'"), main.indexOf("ipcMain.handle('projects:setActive'"));
  assert.match(h, /P\.removeProject\(state, id\)/);
  assert.doesNotMatch(h, /rmSync\(p\.dir|rmSync\(.*\.dir/);
});
