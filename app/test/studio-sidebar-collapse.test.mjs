// The Studio sidebar collapse toggle: persisted like the scene toggle, labels from locales.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const js = fs.readFileSync(new URL('../renderer/studio.js', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../renderer/studio.css', import.meta.url), 'utf8')

test('sidebar toggle persists its state and uses locale labels', () => {
  assert.match(js, /localStorage\.setItem\(SIDE_KEY, collapsed \? '1' : '0'\)/)
  assert.match(js, /localStorage\.getItem\(SIDE_KEY\) === '1'/)
  assert.match(js, /t\('studio\.showSidebar'\)/)
  assert.match(js, /t\('studio\.hideSidebar'\)/)
  for (const lang of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(new URL(`../locales/${lang}.json`, import.meta.url), 'utf8'))
    assert.ok(j.studio.hideSidebar && j.studio.showSidebar, lang)
  }
})

test('collapsed sidebar shrinks with a transition and keeps the toggle', () => {
  assert.match(css, /body\.studio\.studio-side-collapsed #studio-sidebar \{\n {2}flex: 0 0 0; width: 0/)
  assert.match(css, /#studio-sidebar \{ transition: flex-basis/)
  assert.match(css, /#studio-sidebar-toggle/)
})

test('toggle sits inside the sidebar when open and top-left of the main area when collapsed', () => {
  assert.match(js, /\(collapsed \? document\.getElementById\('titlebar'\) : bar\)\?\.\[collapsed \? 'prepend' : 'append'\]\(sideToggle\)/)
  assert.doesNotMatch(js, /bar\.after\(sideToggle\)/)
  assert.match(css, /#studio-sidebar-toggle \{\n[^}]*position: absolute; top: 10px; right: 0/)
  assert.match(css, /studio-side-collapsed #studio-sidebar-toggle \{ position: static;[^}]*-webkit-app-region: no-drag/)
  assert.match(css, /body\.studio #body \{ position: relative; padding: 0 var\(--pad\) 0 0; \}/)
  assert.match(css, /studio-side-collapsed #body \{ gap: 0; \}/)
  assert.match(js, /bar\.toggleAttribute\('inert', collapsed\)/)
})
