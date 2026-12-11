// Regression: the project picked in the start screen (new session) must not snap back to the sidebar's active project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startProjectValue } from '../src/studio-view.mjs';

const projects = [{ id: 'a', name: 'A', active: true }, { id: 'b', name: 'B' }];

test('a project chosen in the start screen wins over the active sidebar project on redraw', () => {
  assert.equal(startProjectValue(projects, 'b', 'a'), 'b');
});

test('without a choice the current project is shown, then the first project', () => {
  assert.equal(startProjectValue(projects, '', 'a'), 'a');
  assert.equal(startProjectValue(projects, '', 'gone'), 'a');
  assert.equal(startProjectValue([], 'b', 'a'), '');
});

test('a choice whose project was removed falls back to the current project', () => {
  assert.equal(startProjectValue(projects, 'gone', 'a'), 'a');
});
