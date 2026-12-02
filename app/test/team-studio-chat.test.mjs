import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatShownFor, chatButtonFor } from '../src/chat-view.mjs';

const src = readFileSync(new URL('../renderer/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../renderer/style.css', import.meta.url), 'utf8');

test('Studio shows a member line (team:<staffId>) as a chat, never the terminal placeholder', () => {
  assert.equal(chatShownFor({ chatView: false, studio: true, isGui: false }), true);
  // a member line is view-only like HQ: no Chat button over a terminal in Studio
  assert.equal(chatButtonFor({ chatView: false, studio: true, isGui: false, chatOff: false, capable: true, hq: true }), false);
});

test('chatCapable routes team: lines through the chat view', () => {
  const fn = src.slice(src.indexOf('function chatCapable(id)'), src.indexOf('const switching'));
  assert.match(fn, /projectId === 'team'/);
});

test('a member line switches the view only and is treated like HQ for the chat button', () => {
  assert.match(src, /\['hq', 'team'\]\.includes\(String\(id \|\| ''\)\.split\(':'\)\[0\]\)/);
  assert.match(src, /\['hq', 'team'\]\.includes\(String\(id\)\.split\(':'\)\[0\]\) \? 'ok'/);
});

test('Studio hides the project scene while a member chat is selected', () => {
  assert.match(src, /classList\.toggle\('studio-team', Boolean\(teamSelected\)\)/);
  assert.match(css, /body\.studio\.studio-team #studio-scene/);
});

test('a member line gets a header and a member-specific empty state', () => {
  const chat = readFileSync(new URL('../renderer/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /chat-member-head/);
  assert.match(chat, /chat\.emptyMember/);
  assert.match(src, /member: String\(id\)\.startsWith\('team:'\)/);
});
