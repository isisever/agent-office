import test from 'node:test';
import assert from 'node:assert/strict';
import { isSelectAllKey, selectAllAction, isTerminalSelectAllKey } from '../src/select-all.mjs';

test('isSelectAllKey: Cmd+A on macOS, Ctrl+A elsewhere, no other modifier', () => {
  assert.equal(isSelectAllKey({ key: 'a', code: 'KeyA', metaKey: true }, true), true);
  assert.equal(isSelectAllKey({ key: 'a', code: 'KeyA', ctrlKey: true }, true), false);
  assert.equal(isSelectAllKey({ key: 'a', code: 'KeyA', ctrlKey: true }, false), true);
  assert.equal(isSelectAllKey({ key: 'ф', code: 'KeyA', ctrlKey: true }, false), true);   // Cyrillic layout
  assert.equal(isSelectAllKey({ key: 'a', code: 'KeyA', ctrlKey: true, shiftKey: true }, false), false);
  assert.equal(isSelectAllKey({ key: 'a', code: 'KeyA', ctrlKey: true, altKey: true }, false), false);   // AltGr
  assert.equal(isSelectAllKey({ key: 'a', code: 'KeyA', metaKey: true }, false), false);
  assert.equal(isSelectAllKey({ key: 'b', code: 'KeyB', ctrlKey: true }, false), false);
});

test('isTerminalSelectAllKey: Ctrl+Shift+A off macOS only; plain Ctrl+A and Cmd+A are untouched', () => {
  const f = isTerminalSelectAllKey;
  assert.equal(f({ code: 'KeyA', ctrlKey: true, shiftKey: true }, false), true);
  assert.equal(f({ code: 'KeyA', ctrlKey: true }, false), false);
  assert.equal(f({ code: 'KeyA', ctrlKey: true, shiftKey: true, altKey: true }, false), false);
  assert.equal(f({ code: 'KeyA', metaKey: true }, true), false);
  assert.equal(f({ code: 'KeyA', ctrlKey: true, shiftKey: true }, true), false);
});

test('selectAllAction: text boxes yes, xterm and other elements no', () => {
  assert.equal(selectAllAction({ tagName: 'TEXTAREA' }), 'select');
  assert.equal(selectAllAction({ tagName: 'INPUT', type: 'text' }), 'select');
  assert.equal(selectAllAction({ tagName: 'INPUT', type: 'checkbox' }), null);
  assert.equal(selectAllAction({ tagName: 'TEXTAREA', disabled: true }), null);
  assert.equal(selectAllAction({ tagName: 'DIV', isContentEditable: true }), 'contents');
  assert.equal(selectAllAction({ tagName: 'DIV' }), null);
  assert.equal(selectAllAction({ tagName: 'TEXTAREA', classList: { contains: (c) => c === 'xterm-helper-textarea' } }), null);
  assert.equal(selectAllAction({ tagName: 'TEXTAREA', closest: (s) => (s === '.xterm' ? {} : null) }), null);
  assert.equal(selectAllAction(null), null);
});
