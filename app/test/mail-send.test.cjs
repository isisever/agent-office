'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../src/mail/access.js');
const MST = require('../src/mail/store.js');

const accounts = [{ id: 'a', sessions: true }, { id: 'b' }, { id: 'c', sessions: true }];
const base = { hq: false, engine: 'claude', desk: false, memberIds: [], accounts, full: false };

test('non-desk session gets only accounts marked sessions', () => {
  assert.deepStrictEqual(A.access(base).ids, ['a', 'c']);
});
test('non-desk without any sessions account gets nothing', () => {
  assert.strictEqual(A.access({ ...base, accounts: [{ id: 'b' }] }), null);
});
test('desk uses its member accounts', () => {
  assert.deepStrictEqual(A.access({ ...base, desk: true, memberIds: ['b'] }).ids, ['b']);
  assert.strictEqual(A.access({ ...base, desk: true, memberIds: [] }), null);
});
test('HQ and non-claude engines get nothing', () => {
  assert.strictEqual(A.access({ ...base, hq: true }), null);
  assert.strictEqual(A.access({ ...base, engine: 'codex' }), null);
});
test('non-desk sessions always get the allow-list only (finding 2)', () => {
  for (const full of [true, false]) {
    const acc = A.access({ ...base, full });
    for (const t of ['mail_accounts', 'mail_draft', 'mail_drafts']) assert.ok(A.toolAllowed(acc, t));
    for (const t of ['mail_read', 'mail_search', 'mail_list']) assert.ok(!A.toolAllowed(acc, t));
  }
  assert.ok(!A.toolAllowed(null, 'mail_draft'));
});
test('a guarded desk may read; a Full-access desk gets no mail server (finding 1)', () => {
  const desk = A.access({ ...base, desk: true, memberIds: ['b'] });
  assert.ok(A.toolAllowed(desk, 'mail_read') && A.toolAllowed(desk, 'mail_list'));
  assert.strictEqual(A.access({ ...base, desk: true, memberIds: ['b'], full: true }), null);
});
test('normalizeAccount keeps sessions only when true', () => {
  const f = { provider: 'imap', address: 'x@example.com', host: 'h', port: 993, user: 'u', smtpHost: 's', smtpPort: 587 };
  const on = MST.normalizeAccount({ id: 'i', ...f, sessions: true });
  const off = MST.normalizeAccount({ id: 'i', ...f });
  if (on) { assert.strictEqual(on.sessions, true); assert.notStrictEqual(off && off.sessions, true); }
});
test('no MCP tool sends and mail:send stays pending-only', () => {
  const mcp = fs.readFileSync(path.join(__dirname, '../src/mail-mcp.js'), 'utf8');
  assert.ok(!/name:\s*'mail_send'/.test(mcp));
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /MACC\.toolAllowed/);
  assert.ok(!/not-a-desk/.test(main));
});
test('Studio sidebar has a Mail row that shows the Mail panel; en and tr keys exist', () => {
  const studio = fs.readFileSync(path.join(__dirname, '../renderer/studio.js'), 'utf8');
  assert.match(studio, /showPanel\('#sb-panel-mail'\)/);
  for (const l of ['en', 'tr']) {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, `../locales/${l}.json`), 'utf8'));
    assert.ok(j.studio.mail && j.studio.mailTitle, l);
  }
});

test('the mail server alone never changes the mode, Auto-approve or connectors (only a desk is guarded)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /const mailGuarded = Boolean\(mailMcp\) && Boolean\(P\.resolvePty\(state, id\)\?\.tab\?\.staffId\)/);
  assert.doesNotMatch(src, /desk: Boolean\(mailMcp\)/);
  assert.doesNotMatch(src, /mailGuard: Boolean\(mailMcp\)/);
  assert.doesNotMatch(src, /if \(mailMcp\) \{\s*\n\s*env\.AGENT_OFFICE_MAIL_GUARD/);
  assert.doesNotMatch(src, /\.\.\.\(mailMcp \|\| prepared\.strict/);
});
test('withMcpDeny adds deny rules for the token folder and keeps existing rules (finding 3)', () => {
  const G = require('../src/mail/guard.js');
  const o = JSON.parse(G.withMcpDeny(JSON.stringify({ permissions: { deny: ['Read(x)'], allow: ['Bash(ls)'] } }), '/u/Agent Office/mcp'));
  assert.ok(o.permissions.deny.includes('Read(x)') && o.permissions.allow.includes('Bash(ls)'));
  for (const t of ['Read', 'Edit', 'Write']) assert.ok(o.permissions.deny.includes(`${t}(//u/Agent Office/mcp/**)`));
  assert.ok(o.permissions.deny.some((r) => r.startsWith('Bash(') && r.includes('/u/Agent Office/mcp')));
  assert.ok(JSON.parse(G.withMcpDeny(null, '/u/mcp')).permissions.deny.length);
});
test('withMcpDeny accepts Windows paths and adds ~, $HOME and ${HOME} forms under the home folder', () => {
  const G = require('../src/mail/guard.js');
  const w = JSON.parse(G.withMcpDeny(null, 'C:\\Users\\me\\AppData\\Agent Office\\mcp', 'C:\\Users\\me'));
  assert.ok(w.permissions.deny.includes('Read(//C:/Users/me/AppData/Agent Office/mcp/**)'));
  assert.ok(w.permissions.deny.includes('Bash(*C:\\Users\\me\\AppData\\Agent Office\\mcp*)'));
  assert.ok(w.permissions.deny.includes('Bash(*~/AppData/Agent Office/mcp*)'));
  const o = JSON.parse(G.withMcpDeny(null, '/home/me/.config/ao/mcp/', '/home/me'));
  for (const f of ['/home/me/.config/ao/mcp', '~/.config/ao/mcp', '$HOME/.config/ao/mcp', '${HOME}/.config/ao/mcp']) assert.ok(o.permissions.deny.includes(`Bash(*${f}*)`), f);
  assert.ok(o.permissions.deny.includes('Read(//home/me/.config/ao/mcp/**)'));
  const out = JSON.parse(G.withMcpDeny(null, '/srv/mcp', '/home/me'));
  assert.ok(!out.permissions.deny.some((r) => r.includes('~') || r.includes('HOME')));
  assert.equal(G.withMcpDeny('{"a":1}', 'relative/mcp'), '{"a":1}');
});
test('main.js answers a refused inbox tool with read-not-allowed, not not-available', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(/!MACC\.toolAllowed\(d, tool\)\) \{[\s\S]*?error: 'read-not-allowed'/.test(src));
});
