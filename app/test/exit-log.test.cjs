const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createExitLog, MAX_BYTES } = require('../src/exit-log.js');

test('appends one line per event with key=value info', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitlog-'));
  const l = createExitLog(path.join(dir, 'sub'), () => new Date('2026-01-02T03:04:05Z'));
  l.log('render-process-gone', { reason: 'oom', exitCode: 9 });
  l.log('window-all-closed');
  assert.strictEqual(fs.readFileSync(l.file, 'utf8'),
    '2026-01-02T03:04:05.000Z render-process-gone reason=oom exitCode=9\n2026-01-02T03:04:05.000Z window-all-closed\n');
});

test('rotates above the size cap and never throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitlog-'));
  const l = createExitLog(dir);
  fs.writeFileSync(l.file, 'x'.repeat(MAX_BYTES + 1));
  l.log('quit');
  assert.ok(fs.existsSync(l.file + '.1'));
  assert.match(fs.readFileSync(l.file, 'utf8'), / quit\n$/);
  assert.doesNotThrow(() => createExitLog('/dev/null/nope').log('x'));
});
