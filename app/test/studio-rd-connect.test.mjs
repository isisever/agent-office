// Studio sidebar: paired-machine rows get a remote desktop Connect button (same enable logic as the Machines panel).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rdConnectState, rdDenyReason } from '../src/rd-connect.mjs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const api = { link: { rdConnect: async () => ({ ok: true }) } }

test('Connect is enabled only for an online machine that speaks rd', () => {
  assert.equal(rdConnectState({ online: true, caps: ['rd', 'manage'] }, api), 'ready')
  assert.equal(rdConnectState({ online: true, caps: ['manage'] }, api), 'update')   // older app: disabled, "update to 1.2" tooltip
  assert.equal(rdConnectState({ online: true }, api), 'update')
  assert.equal(rdConnectState({ online: false, caps: ['rd'] }, api), 'off')
  assert.equal(rdConnectState({ online: true, caps: ['rd'] }, { link: {} }), 'off')
})

test('refusal reasons map to locale keys', () => {
  assert.equal(rdDenyReason({ reason: 'busy' }), 'busy')
  assert.equal(rdDenyReason({ reason: 'weird' }), 'error')
  assert.equal(rdDenyReason(null), 'error')
})

test('the sidebar row renders the button, disables it from the state and opens the Machines panel', () => {
  const src = read('../renderer/studio.js')
  assert.match(src, /rdConnectState\(d, api\)/)
  assert.match(src, /disabled: st !== 'ready' \|\| busy/)
  assert.match(src, /connectNeedsUpdate/)
  assert.match(src, /onclick: \(\) => hooks\.showPanel\('#machines-panel'\)/)
  for (const f of ['en', 'tr']) assert.ok(JSON.parse(read(`../locales/${f}.json`)).machines.connectNeedsUpdate)
})
