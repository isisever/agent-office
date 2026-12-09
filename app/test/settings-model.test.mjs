// The shared settings model (contract v3.122): node --test app/test/settings-model.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SECTIONS, SETTINGS, OFFICE_ORDER, settingsOf, controlKind, filterSettings, firstMatchSection, keepAwakeView } from '../src/settings-model.mjs'
import { studioKey } from '../src/studio-keys.mjs'

const sidebarSrc = readFileSync(new URL('../renderer/sidebar.js', import.meta.url), 'utf8')

test('sections: the fourteen Studio sections, unique, each with an icon and at least one setting', () => {
  assert.deepEqual(SECTIONS.map((s) => s.id), ['general', 'sessions', 'accounts', 'mail', 'projects', 'icloud', 'team', 'voice', 'mcp', 'network', 'devices', 'hq', 'office', 'about'])
  for (const s of SECTIONS) {
    assert.ok(s.icon, s.id)
    assert.ok(settingsOf(s.id).length > 0, `${s.id} has no settings`)
  }
  const ids = new Set(SECTIONS.map((s) => s.id))
  for (const s of SETTINGS) assert.ok(ids.has(s.section), `${s.key}: unknown section ${s.section}`)
})

test('keys are unique; every Office popup row appears exactly once in the model, and only those', () => {
  const keys = SETTINGS.map((s) => s.key)
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(new Set(OFFICE_ORDER).size, OFFICE_ORDER.length)
  for (const row of OFFICE_ORDER) {
    const n = SETTINGS.filter((s) => s.office === row).length
    if (row === 'voice') assert.equal(n, 9, 'the voice block: enabled, language, model, send, key + 4 conversation rows')
    else assert.equal(n, 1, `${row} must appear exactly once`)
  }
  for (const s of SETTINGS) {
    if (s.studioOnly) assert.equal(s.office, undefined, s.key)
    else assert.ok(OFFICE_ORDER.includes(/** @type {string} */ (s.office)), `${s.key} is not in the Office popup`)
  }
})

test('the Office popup lays its rows out by OFFICE_ORDER; every non-group row has a label and control', () => {
  assert.match(sidebarSrc, /OFFICE_ORDER\.flatMap/)
  for (const row of OFFICE_ORDER.filter((r) => r !== 'voice' && r !== 'skills')) {
    assert.match(sidebarSrc, new RegExp(`officeRows = \\{[^}]*\\b${row}: `), `officeRows.${row}`)
    assert.match(sidebarSrc, new RegExp(`officeControls = \\{[^\\n]*\\b${row}: \\[`), `officeControls.${row}`)
  }
})

test('Office-only settings sit in the Office section; keep-awake stays in Sessions', () => {
  for (const s of SETTINGS.filter((x) => x.officeOnly)) assert.equal(s.section, 'office', s.key)
  assert.equal(SETTINGS.find((s) => s.key === 'keepAwake')?.section, 'sessions')
})

test('controlKind: segmented for 2–4 options, a select otherwise', () => {
  assert.equal(controlKind('choice', 2), 'segmented')
  assert.equal(controlKind('choice', 4), 'segmented')
  assert.equal(controlKind('choice', 5), 'select')
  assert.equal(controlKind('choice', 1), 'select')
  assert.equal(controlKind('switch'), 'switch')
})

test('filterSettings: every word in label or description, case-insensitive; empty keeps all', () => {
  const text = (s) => ({ label: `Label ${s.key}`, description: s.key === 'sleep' ? 'Put idle sessions to sleep' : 'other' })
  assert.equal(filterSettings(SETTINGS, '', text).length, SETTINGS.length)
  assert.deepEqual(filterSettings(SETTINGS, 'IDLE sessions', text).map((s) => s.key), ['sleep'])
  assert.deepEqual(filterSettings(SETTINGS, 'label keepawake', text).map((s) => s.key), ['keepAwake'])
  assert.deepEqual(filterSettings(SETTINGS, 'nothing-like-this', text), [])
  assert.equal(firstMatchSection(filterSettings(SETTINGS, 'idle', text)), 'sessions')
  assert.equal(firstMatchSection([]), null)
})

test('keepAwakeView: the checked option and active unless off', () => {
  const opts = [{ value: 'off', text: 'Off' }, { value: 'working', text: 'While agents work' }, { value: 'always', text: 'Always' }]
  assert.deepEqual(keepAwakeView(opts, 'off'), { items: opts.map((o) => ({ ...o, checked: o.value === 'off' })), active: false, currentText: 'Off' })
  const w = keepAwakeView(opts, 'working')
  assert.equal(w.active, true)
  assert.equal(w.currentText, 'While agents work')
  assert.equal(keepAwakeView(opts, 'bogus').active, false)
})

test('⌘, (Ctrl+, elsewhere) opens Settings in Studio only', () => {
  assert.deepEqual(studioKey({ mac: true, meta: true, code: 'Comma' }, 'studio'), { type: 'settings' })
  assert.deepEqual(studioKey({ mac: false, ctrl: true, code: 'Comma' }, 'studio'), { type: 'settings' })
  assert.equal(studioKey({ mac: true, meta: true, code: 'Comma' }, 'office'), null)
  assert.equal(studioKey({ mac: true, meta: true, shift: true, code: 'Comma' }, 'studio'), null)
})

test('every Studio nav id has a pane: settings, a label, and a renderer case for each custom row; the page only uses the real preload bridge', () => {
  const studioSrc = readFileSync(new URL('../renderer/studio-settings.js', import.meta.url), 'utf8')
  const preloadSrc = readFileSync(new URL('../preload.js', import.meta.url), 'utf8')
  const en = JSON.parse(readFileSync(new URL('../locales/en.json', import.meta.url), 'utf8'))
  for (const sec of SECTIONS) {
    assert.ok(settingsOf(sec.id).length > 0, `${sec.id}: no settings`)
    assert.ok(en.studio?.set?.section?.[sec.id], `${sec.id}: no nav label`)
  }
  for (const s of SETTINGS.filter((x) => x.type === 'custom' && !x.officeOnly)) assert.ok(studioSrc.includes(`case '${s.key}'`), `${s.key}: no renderer case`)
  // the bridge is window.agentOffice (preload); window.api does not exist and made the Network pane throw
  assert.ok(!/\)\.api\.|window\.api\b/.test(studioSrc), 'studio-settings.js uses window.api')
  for (const m of studioSrc.matchAll(/agentOffice\.(\w+)\.(\w+)\(/g)) assert.ok(new RegExp(`\\b${m[1]}: \\{[\\s\\S]*?\\b${m[2]}:`).test(preloadSrc), `preload lacks ${m[1]}.${m[2]}`)
})

test('iCloud backup: a Studio section with a cloud icon, wired to the shared component, searchable in en and tr', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const sec = SECTIONS.find((s) => s.id === 'icloud')
  assert.equal(sec?.icon, 'cloud')
  assert.ok(SECTIONS.findIndex((s) => s.id === 'icloud') < SECTIONS.findIndex((s) => s.id === 'about'))
  assert.ok(settingsOf('icloud').some((s) => s.key === 'icloud' && s.type === 'custom'))
  assert.ok(read('../renderer/studio-icons.js').includes('cloud:'))
  assert.ok(read('../renderer/studio-settings.js').includes("case 'icloud'"))
  assert.ok(read('../renderer/sidebar.js').includes('icloudSection: () =>'))
  for (const lang of ['en', 'tr']) {
    const loc = JSON.parse(read(`../locales/${lang}.json`))
    assert.ok(loc.studio.set.section.icloud, `${lang}: section label`)
    const textOf = (s) => ({ label: loc.settings.label[s.key] || '', description: loc.settings.desc[s.key] || '' })
    const all = settingsOf('icloud')
    for (const q of ['icloud', 'yedek', 'backup', 'geri yükle', 'restore']) assert.ok(filterSettings(all, q, textOf).length, `${lang}: "${q}" finds nothing`)
  }
  assert.equal(JSON.parse(read('../locales/tr.json')).studio.set.section.icloud, 'iCloud yedeği')
})

test('mail section: wired from the model through the sidebar to the mail panel, texts in en and tr', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  assert.ok(read('../renderer/sidebar.js').includes('mailSection: () => mail?.section()'))
  assert.ok(read('../renderer/studio-settings.js').includes("sb()?.mailSection?.()"))
  assert.ok(read('../renderer/mail.js').includes('api.setSessions(a.id'))
  for (const lang of ['en', 'tr']) {
    const d = JSON.parse(read(`../locales/${lang}.json`))
    for (const v of [d.studio.set.section.mail, d.studio.set.mailOff, d.settings.label.mailAccounts, d.settings.desc.mailAccounts]) assert.ok(v, `${lang}: missing mail settings text`)
  }
})
