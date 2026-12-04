'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { applyBackgroundSwitches } = require('../src/bg-switches');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('background switches stop Chromium from starving hidden or minimized renderers', () => {
  const seen = new Map();
  applyBackgroundSwitches({ commandLine: { appendSwitch: (k, v) => seen.set(k, v) } });
  assert.ok(seen.has('disable-renderer-backgrounding'));
  assert.ok(seen.has('disable-background-timer-throttling'));
  assert.match(seen.get('disable-features'), /CalculateNativeWinOcclusion/);
});

test('main.js applies them before ready; capture window is unthrottled and unparented', () => {
  const main = read('main.js');
  const i = main.indexOf('applyBackgroundSwitches(app)');
  assert.ok(i > 0 && i < main.indexOf('app.whenReady()'));
  const host = read('src', 'rd-host.js');
  assert.match(host, /backgroundThrottling: false/);
  assert.doesNotMatch(host, /new BrowserWindow\(\{ show: false[^)]*parent:/);
});

test('minimize handler only logs', () => {
  assert.match(read('main.js'), /win\.on\('minimize', \(\) => exitLog\.log\('window-minimize'\)\);/);
});
