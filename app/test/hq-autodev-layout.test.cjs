'use strict';
// The HQ board "Needs you" list: item text must shrink/truncate and the actions must be spaced.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'style.css'), 'utf8');
const rule = (sel) => (css.match(new RegExp(`^${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`, 'm')) || [])[1] || '';

test('autodev item is a spaced flex row', () => {
  const r = rule('.hq-autodev-item');
  assert.match(r, /display:\s*flex/);
  assert.match(r, /gap:\s*\d+px/);
});

test('autodev text truncates instead of running into the actions', () => {
  const r = rule('.hq-autodev-text');
  assert.match(r, /min-width:\s*0/);
  assert.match(r, /text-overflow:\s*ellipsis/);
});

test('autodev box separates itself from the column headers', () => {
  assert.match(rule('.hq-autodev'), /margin:\s*0 0 \d+px/);
});
