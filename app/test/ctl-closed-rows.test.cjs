const test = require('node:test');
const assert = require('node:assert');
const CTLS = require('../src/ctl-sessions.js');

test('a closed session with a today row keeps it, flagged closed, and is counted once as a closed row', () => {
  const deliveries = [{ sessionId: 's1', doneAt: 5, isOk: true, description: 'w' }];
  const shown = CTLS.projectRows([], [], new Map(), true, deliveries, []);
  const { rows, added } = CTLS.mergeClosed(shown, [{ sessionId: 's1', title: 'One', at: 9 }]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].closed, true);
  assert.strictEqual(rows[0].workers, 1);
  assert.strictEqual(added, 1);
  assert.strictEqual(CTLS.closedCount(deliveries) + added, 2);   // one closed session row + one ended worker
});

test('closed entries without a row are appended newest first and counted', () => {
  const { rows, added } = CTLS.mergeClosed([], [{ sessionId: 'a', at: 1 }, { sessionId: 'b', at: 2 }], (x) => ({ canOpen: x.sessionId === 'b' }));
  assert.deepStrictEqual(rows.map((r) => r.sid), ['b', 'a']);
  assert.ok(rows.every((r) => r.closed === true && r.running === false));
  assert.strictEqual(rows[0].canOpen, true);
  assert.strictEqual(added, 2);
});

test('a running or main row is never flagged closed', () => {
  const { rows } = CTLS.mergeClosed([{ sid: 'x', at: 1, running: true, main: false }], [{ sessionId: 'x', at: 2 }]);
  assert.notStrictEqual(rows[0].closed, true);
});

test('a sleeping row is not flagged closed and not counted', () => {
  const { rows, added } = CTLS.mergeClosed([{ sid: 'z', at: 1, running: false, main: false, sleeping: true }], [{ sessionId: 'z', at: 2 }]);
  assert.notStrictEqual(rows[0].closed, true);
  assert.strictEqual(added, 0);
});
