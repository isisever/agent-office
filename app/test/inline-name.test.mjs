import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blurAction, shouldCommit, guardNameInput } from '../src/inline-name.mjs';

test('blurAction: click elsewhere in a focused window commits', () => {
  assert.equal(blurAction({ finished: false, connected: true, windowFocused: true }), 'commit');
});
test('blurAction: window losing focus never commits, it refocuses', () => {
  assert.equal(blurAction({ finished: false, connected: true, windowFocused: false }), 'refocus');
});
test('blurAction: replaced by a redraw or already finished is ignored', () => {
  assert.equal(blurAction({ finished: false, connected: false, windowFocused: true }), 'ignore');
  assert.equal(blurAction({ finished: true, connected: true, windowFocused: true }), 'ignore');
});
test('shouldCommit: empty or cancelled never commits', () => {
  assert.equal(shouldCommit(true, 'N'), true);
  assert.equal(shouldCommit(true, ''), false);
  assert.equal(shouldCommit(false, 'N'), false);
});

function fake() {
  const ls = {};
  const input = { value: 'N', isConnected: true, selectionStart: 1, selectionEnd: 1,
    addEventListener: (t, f) => { ls[t] = f; }, focus() { doc.activeElement = input; }, select() {}, setSelectionRange() {} };
  const wl = {};
  const win = { addEventListener: (t, f) => { wl[t] = f; }, removeEventListener: () => {} };
  const doc = { activeElement: null, hasFocus: () => doc.focused, focused: true };
  return { input, ls, wl, win, doc };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test('guardNameInput: window blur does not commit and refocuses on return; Enter commits', async () => {
  const f = fake(); const calls = [];
  guardNameInput(f.input, { finish: (ok) => calls.push(ok), win: f.win, doc: f.doc });
  await tick();
  f.doc.focused = false; f.doc.activeElement = null; f.ls.blur(); await tick();
  assert.deepEqual(calls, []);
  f.doc.focused = true; f.wl.focus();
  assert.equal(f.doc.activeElement, f.input);
  f.ls.keydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, [true]);
});
test('guardNameInput: blur from a redraw removing the input does not commit; click-away commits; Esc cancels', async () => {
  let f = fake(); let calls = [];
  guardNameInput(f.input, { finish: (ok) => calls.push(ok), win: f.win, doc: f.doc });
  f.input.isConnected = false; f.ls.blur(); await tick();
  assert.deepEqual(calls, []);
  f = fake(); calls = [];
  guardNameInput(f.input, { finish: (ok) => calls.push(ok), win: f.win, doc: f.doc });
  f.ls.blur(); await tick();
  assert.deepEqual(calls, [true]);
  f = fake(); calls = [];
  guardNameInput(f.input, { finish: (ok) => calls.push(ok), win: f.win, doc: f.doc });
  f.ls.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(calls, [false]);
});
test('guardNameInput: draft/caret restored into a rebuilt input', async () => {
  const f = fake(); const state = { draft: 'Nam', start: 2, end: 2 };
  let sel; f.input.setSelectionRange = (a, b) => { sel = [a, b]; };
  guardNameInput(f.input, { finish() {}, state, win: f.win, doc: f.doc });
  await tick();
  assert.equal(f.input.value, 'Nam'); assert.deepEqual(sel, [2, 2]);
});

test('guardNameInput: dragging inside the input does not drag the card; dragging returns after editing', async () => {
  const f = fake(); const calls = [];
  const attrs = { draggable: 'true' };
  const card = { getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; }, parentElement: null };
  f.input.parentElement = card;
  guardNameInput(f.input, { finish: (ok) => calls.push(ok), win: f.win, doc: f.doc });
  await tick();
  let stopped = false;
  f.ls.mousedown({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.equal(attrs.draggable, 'false');   // the card cannot start a drag while editing
  let prevented = false;
  f.ls.dragstart({ preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true);
  f.ls.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(attrs.draggable, 'true');    // reordering by drag works again
  assert.deepEqual(calls, [false]);
});
