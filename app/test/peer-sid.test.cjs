'use strict';
// A peer-named session id is honoured only for a live tab of the project, read from that tab's own folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TIO = require('../src/transfer-io.js');
const P = require('../src/projects.js');

test('peerTranscript refuses unknown, foreign and path-like sids', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-sid-'));
  const cfg = path.join(home, 'cfg');
  const dirA = path.join(home, 'projA');
  const dirB = path.join(home, 'projB');
  const deskA = path.join(home, 'projA-wt-2');
  for (const d of [dirA, dirB, deskA]) fs.mkdirSync(d, { recursive: true });
  const put = (dir, sid) => {
    const h = P.historyDir(dir, cfg, home);
    fs.mkdirSync(h, { recursive: true });
    fs.writeFileSync(path.join(h, `${sid}.jsonl`), '{}\n');
    return path.join(h, `${sid}.jsonl`);
  };
  const mainFile = put(dirA, 'sess-main');
  const deskFile = put(deskA, 'sess-desk');
  put(dirB, 'sess-other');
  put(dirA, 'sess-dead');   // exists on disk but is not a live tab
  const live = [{ sid: 'sess-main', dir: dirA, configDir: cfg }, { sid: 'sess-desk', dir: deskA, configDir: cfg }];
  assert.equal(TIO.peerTranscript(live, 'sess-main', home).file, mainFile);
  assert.equal(TIO.peerTranscript(live, 'sess-desk', home).file, deskFile);   // a desk tab opens from its own folder
  assert.equal(TIO.peerTranscript(live, 'sess-unknown', home), null);
  assert.equal(TIO.peerTranscript(live, 'sess-other', home), null);          // another project's session
  assert.equal(TIO.peerTranscript(live, 'sess-dead', home), null);           // not in the live tab list
  assert.equal(TIO.peerTranscript(live, '../projB/sess-other', home), null);
  assert.equal(TIO.peerTranscript(live, '..', home), null);
  assert.equal(TIO.findTranscriptIn(dirA, '../x', cfg, home), null);
  assert.equal(TIO.findTranscriptIn(dirA, 'sess-other', cfg, home), null);   // no global fallback
});

test('controller lookup (findTranscriptIn): a past session of the project folder opens, others are refused', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctl-sid-'));
  const cfg = path.join(home, 'cfg');
  const dirA = path.join(home, 'projA');
  const dirB = path.join(home, 'projB');
  for (const d of [dirA, dirB]) fs.mkdirSync(d, { recursive: true });
  const put = (dir, sid) => {
    const h = P.historyDir(dir, cfg, home);
    fs.mkdirSync(h, { recursive: true });
    fs.writeFileSync(path.join(h, `${sid}.jsonl`), '{}\n');
    return path.join(h, `${sid}.jsonl`);
  };
  const past = put(dirA, 'sess-past');
  put(dirB, 'sess-other');
  assert.equal(TIO.findTranscriptIn(dirA, 'sess-past', cfg, home).file, past);   // not live, still opens
  assert.equal(TIO.findTranscriptIn(dirA, 'sess-nope', cfg, home), null);
  assert.equal(TIO.findTranscriptIn(dirA, 'sess-other', cfg, home), null);
  assert.equal(TIO.findTranscriptIn(dirA, '../projB/sess-other', cfg, home), null);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('function linkSessionOf('), main.indexOf("ipcMain.handle('chat:read'"));
  assert.match(fn, /controller\) \{[\s\S]*findTranscriptIn[\s\S]*unknown-session/);
  assert.match(fn, /peerTranscript/);
});
