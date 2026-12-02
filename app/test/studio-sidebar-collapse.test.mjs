// The Studio sidebar collapse toggle: persisted like the scene toggle, labels from locales.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const js = fs.readFileSync(new URL('../renderer/studio.js', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../renderer/studio.css', import.meta.url), 'utf8')

test('sidebar toggle persists its state and uses locale labels', () => {
  assert.match(js, /localStorage\.setItem\(SIDE_KEY, collapsed \? '1' : '0'\)/)
  assert.match(js, /localStorage\.getItem\(SIDE_KEY\) === '1'/)
  assert.match(js, /'studio\.showSidebarTip'/)
  assert.match(js, /'studio\.hideSidebarTip'/)
  for (const lang of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(new URL(`../locales/${lang}.json`, import.meta.url), 'utf8'))
    assert.ok(j.studio.hideSidebarTip && j.studio.showSidebarTip, lang)
  }
})

test('collapsed sidebar shrinks with a transition and keeps the toggle', () => {
  assert.match(css, /body\.studio\.studio-side-collapsed #studio-sidebar \{\n {2}flex: 0 0 0; width: 0/)
  assert.match(css, /#studio-sidebar \{ transition: flex-basis/)
  assert.match(css, /#studio-sidebar-toggle/)
})

test('toggle lives in the top toolbar, never inside the collapsing sidebar', () => {
  assert.match(js, /if \(sideToggle\.parentElement !== header\) header\.prepend\(sideToggle\)/)
  assert.doesNotMatch(js, /bar\.append\(sideToggle\)|\.\[collapsed \? 'prepend' : 'append'\]\(sideToggle\)/)
  assert.match(css, /body\.studio #studio-sidebar-toggle \{\n {2}display: inline-grid;[^}]*-webkit-app-region: no-drag/)
  assert.doesNotMatch(css, /#studio-sidebar-toggle \{[^}]*position: absolute/)
  assert.match(css, /studio-side-collapsed #body \{ gap: 0; \}/)
  assert.match(js, /bar\.toggleAttribute\('inert', collapsed\)/)
})

test('View menu item, shortcut and TR+EN labels exist', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8')
  assert.match(main, /T\('main\.toggleSidebar'\), accelerator: 'CmdOrCtrl\+Shift\+B', click: \(\) => send\('sidebar:toggle'\)/)
  for (const lang of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(new URL(`../locales/${lang}.json`, import.meta.url), 'utf8'))
    assert.ok(j.main.toggleSidebar && j.studio.showSidebarTip.includes('{key}') && j.studio.hideSidebarTip.includes('{key}'), lang)
  }
})
