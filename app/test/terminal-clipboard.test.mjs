import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { osc52Text, attachTerminalClipboard, INPUT_WINDOW_MS } from '../src/terminal-clipboard.mjs';

const require = createRequire(import.meta.url);
const { writeClipboard, CLIPBOARD_MAX_BYTES } = require('../src/clipboard-write.js');
const { ptyEnv } = require('../src/accounts.js');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

/** A DOM-like target: listeners are a set per type, so the same function is added once. */
function target() {
  const on = new Map();
  return {
    addEventListener: (type, fn) => { if (!on.has(type)) on.set(type, new Set()); on.get(type).add(fn); },
    removeEventListener: (type, fn) => { on.get(type)?.delete(fn); },
    fire: (type, e = {}) => { for (const fn of [...(on.get(type) || [])]) fn(e); },
  };
}

function setup() {
  const h = { written: [], active: true, selection: '', time: 1000, el: target(), win: target() };
  const term = {
    parser: { registerOscHandler: (id, fn) => { h.oscId = id; h.osc = fn; } },
    onSelectionChange: (fn) => { h.select = (text) => { h.selection = text; fn(); }; },
    hasSelection: () => !!h.selection,
    getSelection: () => h.selection,
  };
  h.clip = attachTerminalClipboard(term, {
    el: h.el, win: h.win, write: (t) => h.written.push(t), active: () => h.active, now: () => h.time,
  });
  h.key = () => h.el.fire('keydown');
  h.press = (button = 0) => { h.win.fire('mousedown', { button }); h.el.fire('mousedown', { button }); };
  h.release = () => h.win.fire('mouseup');
  return h;
}

test('OSC 52 payload: clipboard target only; queries and junk are ignored', () => {
  assert.equal(osc52Text(`c;${b64('şğİı — ok\nline 2')}`), 'şğİı — ok\nline 2');
  assert.equal(osc52Text(`;${b64('x')}`), 'x');
  assert.equal(osc52Text(`pc;${b64('x')}`), 'x');
  for (const bad of [`p;${b64('x')}`, `s0;${b64('x')}`, 'c;?', 'c;', 'c;not base64!', b64('x'), `c;${'A'.repeat(2_000_004)}`]) {
    assert.equal(osc52Text(bad), null, bad.slice(0, 20));
  }
});

test('OSC 52 needs recent input and an active pane', () => {
  const h = setup();
  const osc = (s) => assert.equal(h.osc(`c;${b64(s)}`), true);
  assert.equal(h.oscId, 52);
  osc('no input yet');
  h.key();
  osc('hello');
  h.active = false;
  osc('background');
  h.active = true;
  h.time += INPUT_WINDOW_MS + 1;
  osc('stale');
  assert.deepEqual(h.written, ['hello']);
});

test('replayed output does not write the clipboard', () => {
  const h = setup();
  h.key();
  const done = h.clip.replay();
  h.osc(`c;${b64('old')}`);
  done();
  h.osc(`c;${b64('new')}`);
  assert.deepEqual(h.written, ['new']);
});

test('copy on select: a drag copies; a plain click and a right click do not', () => {
  const h = setup();
  h.press();
  h.select('picked');
  h.release();
  h.press(); // click with the old selection still there
  h.release();
  h.press(2);
  h.select('menu');
  h.release();
  assert.deepEqual(h.written, ['picked']);
});

test('a lost mouseup leaves nothing that copies a later Select All', () => {
  for (const [type, e] of [['mousemove', { buttons: 0 }], ['blur', {}], ['mousedown', { button: 0 }]]) {
    const h = setup();
    h.press();
    h.win.fire(type, e);
    h.select('everything'); // Select All from the menu
    h.release();
    assert.deepEqual(h.written, [], type);
  }
});

test('clipboard:write: main window only, at most 2 MB', () => {
  const written = [];
  const clipboard = { writeText: (t) => written.push(t.length) };
  const win = { webContents: {}, isDestroyed: () => false };
  const max = 'a'.repeat(CLIPBOARD_MAX_BYTES);
  assert.equal(writeClipboard(win.webContents, max, win, clipboard), true);
  assert.equal(writeClipboard(win.webContents, `${max}a`, win, clipboard), false);
  assert.equal(writeClipboard(win.webContents, 'ş'.repeat(CLIPBOARD_MAX_BYTES / 2 + 1), win, clipboard), false);
  assert.equal(writeClipboard({}, 'x', win, clipboard), false);
  assert.equal(writeClipboard(win.webContents, 'x', null, clipboard), false);
  assert.deepEqual(written, [CLIPBOARD_MAX_BYTES]);
});

test('macOS ptys without a locale get a UTF-8 one', () => {
  assert.equal(ptyEnv({}, null, 'darwin').LC_CTYPE, 'en_US.UTF-8');
  assert.equal(ptyEnv({ LANG: 'tr_TR.UTF-8' }, null, 'darwin').LC_CTYPE, undefined);
  assert.equal(ptyEnv({}, null, 'linux').LC_CTYPE, undefined);
});

test('app.js writes buffered output through term.replay', () => {
  const app = readFileSync(new URL('../renderer/app.js', import.meta.url), 'utf8');
  assert.match(app, /pending\.delete\(id\);\s*if \(buf\.data\) term\.replay\(buf\.data\);/);
  assert.doesNotMatch(app, /term\.write\(buf\.data\)/);
});
