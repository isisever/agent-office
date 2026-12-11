// Studio Meetings entry: row, board page flag, CSP and macOS-only gating.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('Studio Meetings row opens the meetings page and is macOS only', () => {
  const src = rd('../renderer/studio.js');
  assert.match(src, /hooks\.isMac && globalThis\.agentOffice\?\.meetings/);
  assert.match(src, /openBoard\('meetings'\) \}, icon\('mic'\)/);
  assert.match(rd('../renderer/app.js'), /tab === 'routines' \|\| tab === 'meetings' \? tab : 'board'/);
});

test('hq-board renders the meetings page through a flag', () => {
  const src = rd('../renderer/hq-board.js');
  assert.match(src, /mtPage = tab === 'meetings'/);
  assert.match(src, /if \(mtPage && api\.meetings\) \{ renderMeetingsPage\(\); return; \}/);
});

test('CSP allows ao-meet media and nothing broader; sidebar panel and REC pill exist', () => {
  const html = rd('../renderer/index.html');
  assert.match(html, /media-src 'self' ao-meet:"/);
  assert.match(html, /id="rec-pill"/);
  assert.match(rd('../renderer/sidebar.js'), /panel\('meetings'/);
  assert.match(rd('../renderer/app.js'), /isMac && api\.meetings\) mountRecPill/);
});

test('the browser mock defines window.agentOffice.hq for ?meetings so mountHq builds the board area', () => {
  const mock = rd('../renderer/dev-mock.js');
  const block = mock.slice(mock.indexOf("if (q.has('meetings') || q.has('recording'))"));
  assert.match(block, /if \(!window\.agentOffice\.hq\)/);
  assert.match(rd('../renderer/hq-board.js'), /if \(!api\?\.hq \|\| !sidebar\) return null;/);
});
