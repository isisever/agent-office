// The Settings page's mail section (renderer/mail.js section()): one row per account with a sessions switch that calls
// mail.setSessions with the flipped value; the list follows setAccounts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// the renderer files are ES modules without a package type: load the source as a module, imports made absolute
const src = readFileSync(new URL('../renderer/mail.js', import.meta.url), 'utf8').replace("'../src/", `'${new URL('../src/', import.meta.url).href}`)
const { createMail } = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)

function node(tag, props, kids) {
  const n = { tag, props: props || {}, kids: [], isConnected: true, replaceChildren(...k) { this.kids = k.flat().filter((x) => x != null) } }
  n.kids = kids.flat().filter((x) => x != null)
  return n
}
const h = (tag, props, ...kids) => node(tag, props, kids)
const find = (n, pred, out = []) => { if (n && typeof n === 'object') { if (pred(n)) out.push(n); for (const k of n.kids || []) find(k, pred, out) } return out }

test('section lists accounts and the switch flips sessions through the IPC', async () => {
  const calls = []
  const api = { setSessions: async (id, on) => { calls.push([id, on]); return { ok: true } }, remove: async () => ({ ok: true }), test: async () => ({ ok: true }) }
  const mail = createMail({ h, t: (k) => k, api, openModal() {}, closeModal() {} })
  mail.setAccounts({ accounts: [{ id: 'a1', label: 'Work', provider: 'exchange', address: 'me@example.com', sessions: false, hasSecret: true }, { id: 'a2', label: 'Home', provider: 'gmail', address: 'h@example.com', sessions: true, hasSecret: true }], encryption: true })
  const box = mail.section()
  const rows = find(box, (n) => n.props?.class?.includes('st-mail-row'))
  assert.equal(rows.length, 2)
  const switches = find(box, (n) => n.props?.role === 'switch')
  // the sessions-on account also shows the read and reply opt-ins (default off; reply disabled until read is on)
  assert.deepEqual(switches.map((s) => s.props['aria-checked']), ['false', 'true', 'false', 'false'])
  assert.equal(switches[3].props.disabled, true)
  await switches[0].props.onclick()
  await switches[1].props.onclick()
  assert.deepEqual(calls, [['a1', true], ['a2', false]])
  mail.setAccounts({ accounts: [], encryption: true })
  assert.equal(find(box, (n) => n.props?.class?.includes('st-mail-row')).length, 0)
})

test('a refused sessions change re-enables the switch and shows the failure', async () => {
  const api = { setSessions: async () => ({ ok: false, error: 'failed' }) }
  const mail = createMail({ h, t: (k) => k, api, openModal() {}, closeModal() {} })
  mail.setAccounts({ accounts: [{ id: 'a1', label: 'Work', provider: 'exchange', address: 'me@example.com', sessions: false, hasSecret: true }], encryption: true })
  const box = mail.section()
  const sw = find(box, (n) => n.props?.role === 'switch')[0]
  await sw.props.onclick()
  assert.equal(sw.disabled, false)
  const err = find(box, (n) => n.props?.role === 'alert')[0]
  assert.equal(err.hidden, false)
  assert.ok(err.textContent.includes('mail.error.failed'))
})
