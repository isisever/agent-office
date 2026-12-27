// "Change folder…" is offered from every project entry point, all through the one relink flow (app.js changeFolder).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('Studio project menu has Change folder…', () => {
  const src = rd('../renderer/studio.js');
  const menu = src.slice(src.indexOf('function projectMenu'), src.indexOf('async function changeFolder'));
  assert.match(menu, /t\('sidebar\.changeFolder'\)/);
  assert.match(menu, /changeFolder\(g\.id\)/);
});
test('Terminal sidebar native menu has Change folder…', () => {
  assert.match(rd('../main.js'), /T\('main\.changeFolder'\), click: \(\) => send\('projects:relinkStart', p\.id\)/);
  assert.match(rd('../preload.js'), /onRelinkStart: listen\('projects:relinkStart'\)/);
  assert.match(rd('../renderer/app.js'), /onRelinkStart\?\.\(\(id\) => \{ void changeFolder\(String\(id\)\)/);
});
test('Settings → Projects shows the folder control', () => {
  const src = rd('../renderer/sidebar.js');
  const inline = src.slice(src.indexOf('projectInline(/** @type {string} */ id)'));
  assert.match(inline.slice(0, 2500), /folderControl\(p\)/);
});
test('a missing folder shows a clickable warning', () => {
  const src = rd('../renderer/studio.js');
  assert.match(src, /g\.dirMissing && !g\.staffOwner && hooks\.changeFolder[\s\S]{0,200}t\('sidebar\.folderMissing'\)/);
  assert.match(rd('../src/studio.js'), /dirMissing: Boolean\(st\.dirMissing\)/);
});
test('a project with a missing folder keeps dirMissing through the real data path (listSessions -> studioGroups)', async () => {
  const { listSessions } = await import('../src/studio.js');
  const { studioGroups } = await import('../src/studio-view.mjs');
  const projects = [{ id: 'a', name: 'Gone', dir: '/nonexistent/gone' }, { id: 'b', name: 'Here', dir: '/tmp' }];
  const status = [{ id: 'a', dirMissing: true }, { id: 'b', dirMissing: false }];
  const groups = studioGroups(listSessions({ projects, status, recent: [] }), {});
  assert.equal(groups.find((g) => g.id === 'a').dirMissing, true);
  assert.equal(groups.find((g) => g.id === 'a').dir, '/nonexistent/gone');
  assert.equal(groups.find((g) => g.id === 'b').dirMissing, false);
});
test('studioGroups keeps engine, home and staffOwner so the sleep button and staff guards work', async () => {
  const { listSessions } = await import('../src/studio.js');
  const { studioGroups } = await import('../src/studio-view.mjs');
  const projects = [{ id: 'a', name: 'Staff', dir: '/tmp', engine: 'claude', staffOwner: 'm1' }, { id: 'b', name: 'Mine', dir: '/tmp' }];
  const groups = studioGroups(listSessions({ projects, status: [], recent: [] }), {});
  const a = groups.find((g) => g.id === 'a'); const b = groups.find((g) => g.id === 'b');
  assert.equal(a.engine, 'claude'); assert.equal(a.staffOwner, 'm1');
  assert.equal(b.engine, 'claude'); assert.equal('staffOwner' in b, false);
  assert.equal(typeof a.home, 'string');
});
test('the shared flow alerts relink errors and both locales have the new keys', () => {
  assert.match(rd('../renderer/app.js'), /async function changeFolder[\s\S]{0,300}alert\(t\(`sidebar\.folderErr\.\$\{r\.error\}`\)\)/);
  for (const l of ['en', 'tr']) {
    const j = JSON.parse(rd(`../locales/${l}.json`));
    assert.ok(j.main.changeFolder && j.studio.set.pgFolder && j.sidebar.changeFolder);
  }
});
test('the Settings folder row shows the new path right after a successful change', () => {
  const src = rd('../renderer/sidebar.js');
  const fn = src.slice(src.indexOf('function folderControl'), src.indexOf('function folderControl') + 1200);
  assert.match(fn, /else if \(r\?\.ok\) \{[^}]*path\.textContent = r\.dir/);
});
test('Settings → Projects shows Savings with its next-session note', () => {
  const src = rd('../renderer/sidebar.js');
  const inline = src.slice(src.indexOf('projectInline(/** @type {string} */ id)'));
  assert.match(inline.slice(0, 2500), /savingsSelect\(p\), h\('div', \{ class: 'st-pnote' \}, t\('sidebar\.savingsNextStart'\)\)/);
  for (const lang of ['en', 'tr']) assert.ok(JSON.parse(rd(`../locales/${lang}.json`)).sidebar.savingsNextStart);
});
test('the phone group label names both things its number counts', () => {
  assert.match(rd('../../ios/AgentOfficeRemote/Sessions.swift'), /Text\("Closed sessions and finished workers \(\\\(detail\.closedTotal\)\)"\)/);
  assert.match(rd('../../ios/AgentOfficeRemote/tr.lproj/Localizable.strings'), /"Closed sessions and finished workers \(%lld\)" = "Kapanan oturumlar ve biten çalışanlar \(%lld\)";/);
});
