'use strict';
// The Studio background rule (non-manager Studio chats): wired in the plugin's prompt.compose, unchanged elsewhere.
// The behaviour itself is tested in plugin/tests/office.test.tsx; this guards the selection conditions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..');
const src = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

test('the background rule is for Studio, no manager, no HQ, no teammate, with an Agent tool only', () => {
  const reg = src('plugin/hooks/register.tsx');
  const m = reg.match(/if \(kind === null[^\n]*\n[^\n]*STUDIO_BG_SECTION_ID[^\n]*/);
  assert.ok(m, 'studio section push present');
  assert.match(m[0], /!e\.traits\.includes\('teammate'\)/);
  assert.match(m[0], /AGENT_OFFICE_STUDIO'\)\) === '1'/);
  assert.match(m[0], /AGENT_TOOLS/);
});

test('the background rule text is short and names the two rules', () => {
  const hq = src('plugin/hooks/hq.ts');
  const t = hq.match(/STUDIO_BG_TEXT = `([^`]*)`/)[1];
  assert.match(t, /run_in_background: true/);
  assert.match(t, /Bash commands \(builds, tests, anything over about 30 seconds\)/);
  assert.ok(t.length < 600, `${t.length} chars`);
});

test('the manager brief Studio bullet allows only short commands in the foreground', () => {
  const reg = src('plugin/hooks/register.tsx');
  assert.match(reg, /In Studio \(a chat the person drives from the app or a phone\) your messages from the person only reach you between tool calls, so run yourself only short read-only or quick commands/);
});
