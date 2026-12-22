import test from 'node:test';
import assert from 'node:assert/strict';
import { osc52Text, attachTerminalClipboard } from '../src/terminal-clipboard.mjs';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function setup() {
  const h = { written: [], active: true, selection: '', on: {} };
  const term = {
    parser: { registerOscHandler: (id, fn) => { h.oscId = id; h.osc = fn; } },
    onSelectionChange: (fn) => { h.changed = fn; },
    hasSelection: () => !!h.selection,
    getSelection: () => h.selection,
  };
  const target = { addEventListener: (type, fn) => { h.on[type] = fn; } };
  attachTerminalClipboard(term, { el: target, win: target, write: (t) => h.written.push(t), active: () => h.active });
  return h;
}

test('OSC 52 payload: UTF-8 base64 is decoded; queries and junk are ignored', () => {
  assert.equal(osc52Text(`c;${b64('şğİı — ok\nline 2')}`), 'şğİı — ok\nline 2');
  assert.equal(osc52Text(`;${b64('x')}`), 'x');
  for (const bad of ['c;?', 'c;', 'c;not base64!', 'c;abc=d', b64('x')]) assert.equal(osc52Text(bad), null, bad);
});

test('OSC 52 writes the clipboard only while the terminal is active', () => {
  const h = setup();
  assert.equal(h.oscId, 52);
  assert.equal(h.osc(`c;${b64('hello')}`), true);
  h.active = false;
  h.osc(`c;${b64('replayed')}`);
  assert.deepEqual(h.written, ['hello']);
});

test('copy on select: a drag copies; a plain click and a right click do not', () => {
  const h = setup();
  h.on.mousedown({ button: 0 });
  h.selection = 'picked';
  h.changed();
  h.on.mouseup();
  h.on.mousedown({ button: 0 }); // click with the old selection still there
  h.on.mouseup();
  delete h.on.mouseup;
  h.on.mousedown({ button: 2 });
  assert.equal(h.on.mouseup, undefined);
  assert.deepEqual(h.written, ['picked']);
});
