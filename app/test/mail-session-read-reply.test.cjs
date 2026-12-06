'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../src/mail/access.js');
const MST = require('../src/mail/store.js');
const GRAPH = require('../src/mail/graph.js');
const MCP = require('../src/mail-mcp.js');

const accounts = [
  { id: 'off', sessions: true },
  { id: 'rd', sessions: true, sessionsRead: true },
  { id: 'rp', sessions: true, sessionsRead: true, sessionsReply: true },
  { id: 'orphan', sessions: true, sessionsReply: true },   // reply without read: never counts
  { id: 'nosess', sessionsRead: true, sessionsReply: true },   // sessions switch off: nothing counts
];
const base = { hq: false, engine: 'claude', desk: false, memberIds: [], accounts, full: false };
const READ = ['mail_list', 'mail_read', 'mail_folders'];

test('default: ordinary sessions get no reading and no reply', () => {
  const acc = A.access({ ...base, accounts: [{ id: 'off', sessions: true }] });
  for (const t of READ) assert.ok(!A.toolAllowed(acc, t), t);
  assert.ok(!A.toolAllowed(acc, 'mail_reply'));
  for (const t of ['mail_accounts', 'mail_draft', 'mail_drafts']) assert.ok(A.toolAllowed(acc, t));
});
test('sessionsRead opens list / read / folders on that account only', () => {
  const acc = A.access({ ...base, accounts: [{ id: 'off', sessions: true }, { id: 'rd', sessions: true, sessionsRead: true }] });
  for (const t of READ) { assert.ok(A.toolAllowed(acc, t), t); assert.deepStrictEqual(A.idsForTool(acc, t), ['rd']); }
  assert.ok(!A.toolAllowed(acc, 'mail_reply'));
  assert.deepStrictEqual(A.idsForTool(acc, 'mail_draft'), ['off', 'rd']);
});
test('sessionsReply opens mail_reply only with sessionsRead and sessions on', () => {
  const acc = A.access(base);
  assert.ok(A.toolAllowed(acc, 'mail_reply'));
  assert.deepStrictEqual(A.idsForTool(acc, 'mail_reply'), ['rp']);
  assert.deepStrictEqual(A.idsForTool(acc, 'mail_read'), ['rd', 'rp']);
  const none = A.access({ ...base, accounts: [accounts[3], accounts[4]] });   // reply without read, and a read without the sessions switch
  assert.ok(!A.toolAllowed(none, 'mail_reply') && !A.toolAllowed(none, 'mail_read'));
});
test('the tool refuses when the switches are off', () => {
  const acc = A.access({ ...base, accounts: [{ id: 'rd', sessions: true, sessionsRead: true }] });
  assert.strictEqual(A.toolAllowed(acc, 'mail_reply'), false);
  assert.strictEqual(A.toolAllowed(acc, 'mail_send'), false);
  assert.strictEqual(A.toolAllowed(null, 'mail_reply'), false);
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /reply-not-allowed/);
});
test('desks and HQ are unchanged; a desk never gets mail_reply', () => {
  const desk = A.access({ ...base, desk: true, memberIds: ['off'] });
  for (const t of [...READ, 'mail_accounts', 'mail_draft', 'mail_drafts']) assert.ok(A.toolAllowed(desk, t), t);
  assert.ok(!A.toolAllowed(desk, 'mail_reply'));
  assert.deepStrictEqual(A.idsForTool(desk, 'mail_list'), ['off']);
  assert.strictEqual(A.access({ ...base, desk: true, memberIds: ['off'], full: true }), null);
  assert.strictEqual(A.access({ ...base, hq: true }), null);
  assert.strictEqual(A.access({ ...base, engine: 'codex' }), null);
});
test('store: opt-ins default off, reply needs read, sessions off clears both, form edit keeps them', () => {
  const f = { provider: 'imap', address: 'x@example.com', host: 'h', port: 993, user: 'u', smtpHost: 's', smtpPort: 587 };
  const a = MST.normalizeAccount({ id: 'i', ...f, sessions: true });
  if (!a) return;
  assert.ok(!a.sessionsRead && !a.sessionsReply);
  assert.ok(!MST.setSessionsAccess(a, 'reply', true).sessionsReply);
  const r = MST.setSessionsAccess(a, 'read', true);
  assert.strictEqual(r.sessionsRead, true);
  const rr = MST.setSessionsAccess(r, 'reply', true);
  assert.strictEqual(rr.sessionsReply, true);
  assert.ok(!MST.setSessionsAccess(rr, 'read', false).sessionsReply);
  const off = MST.setSessions(rr, false);
  assert.ok(!off.sessions && !off.sessionsRead && !off.sessionsReply);
  assert.ok(!MST.normalizeAccount({ id: 'i', ...f, sessionsRead: true }).sessionsRead);   // no sessions switch: dropped
  const edited = MST.accountFromForm([rr], { id: 'i', ...f, provider: 'imap', sessions: true });
  if (edited.account) assert.strictEqual(edited.account.sessionsReply, true);
});
test('MCP: mail_reply and mail_folders exist; reply is not read-only and states the explicit-ask rule', () => {
  const names = MCP.TOOLS.map((t) => t.name);
  assert.ok(names.includes('mail_reply') && names.includes('mail_folders'));
  assert.ok(!MCP.READ_ONLY.includes('mail_reply'));
  assert.ok(MCP.READ_ONLY.includes('mail_folders'));
  const t = MCP.TOOLS.find((x) => x.name === 'mail_reply');
  assert.match(t.description, /explicitly asked/);
  assert.match(t.description, /One mail per call/);
  assert.deepStrictEqual(t.inputSchema.required, ['id', 'body']);
  assert.ok(!('to' in t.inputSchema.properties));   // no arbitrary recipients
  assert.ok(MCP.TOOLS.find((x) => x.name === 'mail_list').inputSchema.properties.folder);
});
test('Graph: folder param reaches the request; subfolders are listed; paths resolve', async () => {
  const urls = [];
  const folderTree = { '/me/mailFolders': [{ id: 'F'.repeat(30), displayName: 'Projects', childFolderCount: 1, unreadItemCount: 2, totalItemCount: 9 }],
    [`/me/mailFolders/${'F'.repeat(30)}/childFolders`]: [{ id: 'S'.repeat(30), displayName: 'Acme', childFolderCount: 0, unreadItemCount: 1, totalItemCount: 4 }] };
  const fetchFn = async (url) => {
    urls.push(url);
    const u = url.replace('https://graph.microsoft.com/v1.0', '');
    const key = Object.keys(folderTree).find((k) => u.split('?')[0] === k);
    return { status: 200, json: async () => ({ value: key ? folderTree[key] : [] }) };
  };
  const all = await GRAPH.folders(fetchFn, 'tok');
  assert.deepStrictEqual(all.map((f) => f.path), ['Projects', 'Projects/Acme']);
  assert.strictEqual(all[1].unread, 1);
  await GRAPH.list(fetchFn, 'tok', { folder: 'projects/acme' });
  assert.ok(urls.some((u) => u.includes(`/me/mailFolders/${'S'.repeat(30)}/messages`)));
  await GRAPH.list(fetchFn, 'tok', {});
  assert.ok(urls.some((u) => u.includes('/me/mailFolders/inbox/messages')));
  await GRAPH.list(fetchFn, 'tok', { folder: 'sentitems' });
  assert.ok(urls.some((u) => u.includes('/me/mailFolders/sentitems/messages')));
  await assert.rejects(() => GRAPH.list(fetchFn, 'tok', { folder: 'nope/none' }), /not-found/);
});
test('main wires folder pass-through for IMAP and the log line carries no body', () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.match(main, /folder: args\.folder/);
  assert.match(main, /mailbox, uid/);
  assert.match(main, /replySent: true/);
  const reply = main.slice(main.indexOf('async function mailReply'), main.indexOf('// IPC for the app'));
  assert.ok(!/mailAudit\([^)]*body/.test(reply));
  assert.ok(!/takeReply|rate-limit/.test(main));
});
