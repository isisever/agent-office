import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';

// renderer files are ES modules in a CommonJS package: load the source as a module
const source = fs.readFileSync(new URL('../renderer/pending-full.js', import.meta.url), 'utf8');
const { createPendingFull } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test('a pending pick is retried until the session takes it, then applied exactly once', async () => {
  const answers = ['busy', 'busy', 'ok'];
  let calls = 0;
  const p = createPendingFull(() => { calls += 1; return answers.shift(); });
  assert.strictEqual(await p.retry(), false);
  p.set();
  assert.strictEqual(await p.retry(), false);
  assert.ok(p.pending);
  await p.retry();
  assert.strictEqual(await p.retry(), true);
  await p.retry();
  assert.strictEqual(calls, 3);
  assert.ok(!p.pending);
});

test('one request is in flight at a time, and a cancel during it is kept', async () => {
  let calls = 0;
  let answer;
  const p = createPendingFull(() => { calls += 1; return new Promise((r) => { answer = r; }); });
  p.set();
  const first = p.retry();
  assert.strictEqual(await p.retry(), false);
  assert.strictEqual(calls, 1);
  p.cancel();
  answer('busy');
  await first;
  assert.ok(!p.pending);
  await p.retry();
  assert.strictEqual(calls, 1);
});

test('the chat retries on idle updates, and drops the pick on another mode or when the session ends', () => {
  const src = fs.readFileSync(new URL('../renderer/chat.js', import.meta.url), 'utf8');
  assert.ok(src.includes("if (key === 'mode' && !retry) pendingFull.cancel();"));
  assert.ok(src.includes('if (busyFull) pendingFull.set();'));
  assert.ok(src.includes('else if (gui && !gui.live.busy) pendingFull.retry()'));
  assert.ok(src.includes('if (was && !gui) pendingFull.cancel();'));
});

test('not-running keeps the pick; a hidden chat retries on a timer that stops once applied', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const answers = ['not-running', 'busy', 'ok'];
  let calls = 0;
  const p = createPendingFull(() => { calls += 1; return answers.shift(); }, 3000);
  const tick = async () => { t.mock.timers.tick(3000); await new Promise((r) => setImmediate(r)); };
  p.set();
  await tick();
  assert.strictEqual(calls, 0, 'a visible chat runs no timer');
  p.setHidden(true);
  await tick();
  assert.ok(p.pending);
  await tick();
  await tick();
  await tick();
  assert.strictEqual(calls, 3);
  assert.ok(!p.pending);
});

test('showing or destroying the chat stops the timer, and a late answer cannot revive a destroyed pick', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  const p = createPendingFull(() => { calls += 1; return 'busy'; }, 3000);
  p.setHidden(true);
  p.set();
  p.setHidden(false);
  t.mock.timers.tick(9000);
  p.setHidden(true);
  p.dispose();
  p.set();
  t.mock.timers.tick(9000);
  assert.strictEqual(calls, 0);
  assert.ok(!p.pending);
});

test('main counts unanswered messages as busy before it restarts a chat for a mode pick', () => {
  const src = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.strictEqual(src.split('voiceTurns.pending(String(id)) || !idleSession').length, 3);
});
