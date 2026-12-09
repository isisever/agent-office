import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const load = async (f) => import(`data:text/javascript;base64,${Buffer.from(fs.readFileSync(new URL(`../renderer/${f}`, import.meta.url), 'utf8').replace("from './icloud-job-view.js'", `from 'data:text/javascript;base64,${Buffer.from(fs.readFileSync(new URL('../renderer/icloud-job-view.js', import.meta.url), 'utf8')).toString('base64')}'`)).toString('base64')}`);
const { icloudSection } = await load('icloud-backup.js');

// Minimal element stand-in: keeps props, children and text so the section can be built and its buttons clicked.
const h = (tag, props = {}, ...kids) => ({ tag, ...props, kids, textContent: '', hidden: false, disabled: false, isConnected: true, append() {}, replaceChildren() {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} });
const t = (k) => k;

function build(apiOver) {
  let statusCalls = 0;
  const api = { status: async () => { statusCalls++; return { ok: true, auto: false, last: 0, location: { root: '', kind: 'unavailable', code: 'icloud-off' } }; }, backup: async () => ({ ok: false, code: 'icloud-off' }), set: async () => ({}), ...apiOver };
  const root = icloudSection({ h, t, api, modal: { open() {}, close() {} } });
  return { root, api, calls: () => statusCalls };
}
const findAll = (n, pred, out = []) => { if (!n || typeof n !== 'object') return out; if (pred(n)) out.push(n); for (const k of n.kids || []) findAll(k, pred, out); return out; };

test('a backup that fails with icloud-off reloads the location panel', async () => {
  const { root, calls } = build();
  await new Promise((r) => setTimeout(r, 0));
  const before = calls();
  const btn = findAll(root, (n) => n.tag === 'button' && n.kids.includes('icloud.backupNow'))[0];
  assert.ok(btn, 'backup button found');
  await btn.onclick();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(calls() > before, 'status was re-read after icloud-off');
});
