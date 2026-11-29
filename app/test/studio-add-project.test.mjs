// The Studio Projects heading "+" menu: Add project is wired through the hook and has en/tr strings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('Projects heading menu offers Add project before New group', () => {
  const src = rd('../renderer/studio.js');
  const i = src.indexOf('function projectsAddItems');
  const body = src.slice(i, i + 500);
  assert.ok(body.indexOf("t('studio.addProject')") > -1);
  assert.ok(body.indexOf("t('studio.addProject')") < body.indexOf("t('studio.newGroup')"));
  assert.match(rd('../renderer/app.js'), /addProject: \(\) => \{ void addProject\(\); \}/);
});

test('en and tr have the add-project strings', () => {
  for (const f of ['en', 'tr']) {
    const s = JSON.parse(rd(`../locales/${f}.json`)).studio;
    assert.ok(s.addProject && s.addMenu, f);
  }
});
