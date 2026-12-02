'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const CTLS = require('../src/ctl-sessions.js');
const { sessionRows, freshPlan, tabIdle } = CTLS;
const W = require('../src/link-wire.js');
const { createCtlQueue, serializeQueue, loadQueue } = require('../src/ctl-queue.js');

test('an open but idle tab is listed under Recent (running false), a live turn is running', () => {
  const recent = [{ id: 'old1', title: 'Old' }];
  const idle = sessionRows({ main: 'cur', mainTitle: 'Current', busy: false, recent });
  assert.equal(idle[0].running, false);
  assert.equal(idle[0].main, true);
  assert.equal(sessionRows({ main: 'cur', busy: true, recent })[0].running, true);
  assert.ok(sessionRows({ main: 'cur', busy: true, recent }).slice(1).every((s) => !s.running));
});

test('main.js derives running from the turn, not from the tab existing', () => {
  const src = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const fn = src.slice(src.indexOf('function ctlProjSessions'), src.indexOf("ipcMain.handle('chat:sessions'"));
  assert.ok(!/running:\s*Boolean\(t\)/.test(fn), 'running must not be Boolean(t)');
  assert.ok(/CTLS\.projectRows\(/.test(fn) && /isTurnBusy|guiTurn/.test(fn));
});

test('a fresh phone message starts a new session; without the flag it is typed into the current one', () => {
  assert.equal(freshPlan({ fresh: true, hasTab: true, idle: true }), 'start');
  assert.equal(freshPlan({ fresh: true, hasTab: false, idle: false }), 'start');
  assert.equal(freshPlan({ fresh: true, hasTab: true, idle: false }), 'wait');   // never replaces a running turn
  assert.equal(freshPlan({ fresh: false, hasTab: true, idle: true }), 'normal');
});

test('the wire keeps the fresh flag of ctl-send and drops anything else', () => {
  const ok = W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi', fresh: true });
  assert.equal(ok.fresh, true);
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi', fresh: 'yes' }).fresh, undefined);
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi' }).fresh, undefined);
});

test('the queue hands the fresh flag to the attempt, and a waiting fresh message stays fresh', () => {
  const seen = [];
  let busy = true;
  const q = createCtlQueue({ attempt: (k, text, meta) => { if (busy) return 'wait'; seen.push([text, meta?.fresh]); return 'ok'; } });
  assert.equal(q.submit('p1', 'first', { fresh: true }), 'queued');
  busy = false;
  q.drain();
  assert.deepEqual(seen, [['first', true]]);
});

test('a queued fresh message keeps fresh across an app restart; plain ones stay plain', () => {
  const q = createCtlQueue({ attempt: () => 'wait' });
  q.submit('p1', 'new one', { fresh: true });
  q.submit('p2', 'plain', {});
  const raw = serializeQueue(q.snapshot());
  const seen = [];
  const q2 = createCtlQueue({ attempt: (k, text, meta) => { seen.push([text, meta?.fresh === true]); return 'ok'; } });
  q2.restore(loadQueue(raw, Date.now()));
  q2.drain();
  assert.deepEqual(seen.sort(), [['new one', true], ['plain', false]]);
});

test('a GUI tab is idle by its own state: an open ask or a running turn waits, an idle one (even without a session yet) does not', () => {
  assert.equal(tabIdle({ gui: true, asks: 1 }), false);
  assert.equal(tabIdle({ gui: true, busy: true }), false);
  assert.equal(tabIdle({ gui: true }), true);
  assert.equal(tabIdle({ gui: true, pidIdle: false }), true);   // the pid file is not consulted for a GUI tab
  assert.equal(tabIdle({ pidIdle: true }), true);
  assert.equal(tabIdle({ pidIdle: false }), false);
  assert.equal(freshPlan({ fresh: true, hasTab: true, idle: tabIdle({ gui: true, busy: true }) }), 'wait');
});

test('main.js uses the tab idleness for a fresh send', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /idle: ctlTabIdle\(id, t\)/);
});

test('the wire keeps the sid of ctl-send and the host passes it on', () => {
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi', sid: 's-2' }).sid, 's-2');
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi' }).sid, undefined);
  assert.equal(W.validateCtl({ t: 'ctl-send', id: 'a1', project: 'p1', text: 'hi', sid: 'bad id!' }).sid, undefined);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/link-host.js'), 'utf8'), /fresh, member, sid, attachments/);
});

test('two open sessions in one project: a send naming the second lands in the second tab', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /if \(op === 'send' && sid\) \{\s*const hit = ctlOpenSessions\(id\)\.find\(\(o\) => o\.sid === sid\);\s*if \(hit\) \{ id = hit\.pid; viaSid = true; \}/);
  assert.match(src, /\(r\.tab && !viaSid\)/);
});

test('the phone lists exactly the open sessions: main first, no history, no duplicates', () => {
  const rows = CTLS.openSessionRows([
    { sid: 'b', title: 'second', busy: true },
    { sid: 'a', title: 'first', main: true },
    { sid: 'b', title: 'dup' },
  ]);
  assert.deepEqual(rows.map((r) => [r.sid, r.main, r.running]), [['a', true, false], ['b', false, true]]);
  assert.deepEqual(CTLS.openSessionRows([]), []);
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.doesNotMatch(src.slice(src.indexOf('function ctlProjSessions')).split('\n}\n')[0], /recent: all/);
});

test('projectRows: sleeping rows follow the open ones, deduped, capped at 30, gated by the phone cap', () => {
  const info = new Map([['s2', { title: 'Yeni oturum 2', at: 2000 }], ['s3', { prompt: 'third prompt', at: 3000 }], ['a', { title: 'open one', at: 1 }], ['m', { title: 'main slept', at: 9 }]]);
  const open = [{ sid: 'b', title: 'second', busy: true }, { sid: 'a', title: 'first', main: true }];
  const asleep = [{ sid: 's2' }, { sid: 's3' }, { sid: 's2' }, { sid: '' }, { sid: 'a' }, { sid: 'elsewhere' }, { sid: 'm' }];
  const rows = CTLS.projectRows(open, asleep, info, true);
  assert.deepEqual(rows.map((r) => [r.sid, r.running, r.main, r.sleeping === true]), [
    ['a', false, true, false], ['b', true, false, false], ['s2', false, false, true], ['s3', false, false, true], ['m', false, false, true]]);
  assert.equal(rows[2].title, 'Yeni oturum 2'); assert.equal(rows[2].at, 2000); assert.equal(rows[3].title, 'third prompt');
  // an old phone (no cap) gets the open sessions only
  assert.deepEqual(CTLS.projectRows(open, asleep, info, false).map((r) => r.sid), ['a', 'b']);
  // the cap counts open rows first
  const many = new Map(Array.from({ length: 40 }, (_, i) => [`x${i}`, { title: `t${i}`, at: i }]));
  const big = CTLS.projectRows(open, Array.from({ length: 40 }, (_, i) => ({ sid: `x${i}` })), many, true);
  assert.equal(big.length, 30); assert.deepEqual(big.slice(0, 2).map((r) => r.sid), ['a', 'b']);
  assert.deepEqual(CTLS.sleepingRows([]), []);
});

test('the wire keeps the sleeping flag only on a not-running row; phones send cap sleep', () => {
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', sessions: [
    { sid: 'm', title: 'main', at: 5, running: true, main: true }, { sid: 's2', title: 'Yeni oturum 2', at: 2000, sleeping: true }, { sid: 's3', title: 'x', at: 1, running: true, sleeping: true }] } });
  assert.deepEqual(ok.proj.sessions.map((s) => s.sleeping), [undefined, true, undefined]);
  assert.ok(W.CTL_CAPS.includes('sleep'));
});

test('a send naming a sleeping session wakes its tab instead of answering stale', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const fn = src.slice(src.indexOf('function ctlOp('), src.indexOf('function ctlOp(') + 9000);
  assert.match(fn, /asleep\.get\(x\)\?\.sessionId\) === sid[\s\S]{0,400}wakePid = pid[\s\S]{0,2000}wake\(wakePid\)[\s\S]{0,80}ctlQueue\.submit/);
});

test('today rows: sessions whose workers delivered today follow the open and sleeping ones, gated by cap workers-today', () => {
  const info = new Map([['a', { title: 'open', at: 1 }], ['d1', { title: 'ended one', at: 5 }], ['d2', { prompt: 'second', at: 6 }]]);
  const open = [{ sid: 'a', title: 'open', main: true }];
  const deliveries = [
    { sessionId: 'd1', doneAt: 100, isOk: true }, { sessionId: 'd1', doneAt: 300, isOk: false }, { sessionId: 'd2', doneAt: 200, isOk: true },
    { sessionId: 'a', doneAt: 400, isOk: true }, { sessionId: 'gone', doneAt: 500, isOk: true }];
  const rows = CTLS.projectRows(open, [], info, true, deliveries);
  assert.deepEqual(rows.map((r) => [r.sid, r.today === true, r.workers, r.failed]), [['a', false, 1, 0], ['gone', true, 1, 0], ['d1', true, 2, 1], ['d2', true, 1, 0]]);
  assert.equal(rows[3].title, 'second');
  assert.equal(rows[1].canOpen, false);   // v3.209 not in the history: kept, titled 'Session', not openable
  assert.equal(rows[0].canOpen, undefined);
  assert.ok(rows.every((r) => r.running === false || r.sid === 'a'));
  assert.deepEqual(CTLS.projectRows(open, [], info, true, null).map((r) => r.sid), ['a']);
  assert.ok(W.CTL_CAPS.includes('workers-today'));
});

test('the wire keeps today rows and the link asks main.js with workersToday', () => {
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', sessions: [
    { sid: 'd1', title: 't', at: 5, today: true, workers: 2, failed: 1 }, { sid: 'd2', title: 't', at: 5, today: true }] } });
  const s = ok.proj.sessions;
  assert.deepEqual([s[0].today, s[0].workers, s[0].failed], [true, 2, 1]);
  assert.equal(s[1].today, undefined);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'link.js'), 'utf8'), /workersToday: this\.peerHas\(d\.pub, 'workers-today'\)/);
});

test('today rows carry a capped per-worker list incl. running workers; the wire cleans it', () => {
  const info = new Map([['d1', { title: 'ended', at: 5 }]]);
  const dl = [{ sessionId: 'd1', type: 'Explore', description: 'find\nit', doneAt: 1, isOk: true }, { sessionId: 'd1', type: 'general', description: 'x', doneAt: 300, isOk: false }];
  for (let i = 0; i < 20; i++) dl.push({ sessionId: 'd1', type: 't', description: 'n', doneAt: 10 + i, isOk: true });
  const rows = CTLS.projectRows([], [], info, false, dl, [{ sessionId: 'd1', type: 'run', description: 'busy', spawnAt: 50 }, { sessionId: 'zz', type: 'run', spawnAt: 1 }]);
  assert.equal(rows.length, 2);   // v3.209 'zz' (not in history) is kept
  assert.equal(rows[0].workers, 23); assert.equal(rows[0].list.length, 23);   // the list cap (WORKER_LIST_MAX) is above 23
  assert.deepEqual([rows[0].list[0].state, rows[0].list[0].name, rows[0].list[1].state], ['running', 'run', 'failed']);
  assert.ok(rows[0].list.find((w) => w.name === 'Explore'));   // oldest last, still listed
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', sessions: [{ ...rows[0], list: [...rows[0].list, { state: 'bogus', at: 1 }] }] } });
  assert.equal(ok.proj.sessions[0].list.length, 23);
  assert.deepEqual(Object.keys(ok.proj.sessions[0].list[0]).sort(), ['at', 'desc', 'name', 'state']);
});

test('worst case 30 today rows x 12 long-named workers stays under the frame budget', () => {
  const info = new Map(); const dl = [];
  for (let i = 0; i < 30; i++) { info.set('s' + i, { title: 'T'.repeat(80), at: 1 }); for (let j = 0; j < 12; j++) dl.push({ sessionId: 's' + i, type: 'x'.repeat(40), description: 'd'.repeat(80), doneAt: 1000 + j, isOk: true }); }
  const rows = CTLS.projectRows([], [], info, false, dl, []);
  assert.equal(rows.length, 30);
  assert.ok(JSON.stringify(rows).length < 48000);
  assert.ok(rows[0].list.length === 12 && rows[29].list === undefined && rows[29].workers === 12);
});

test('v3.209 closed workers: unknown session kept with a description title, open-session workers ride its row, true closedCount', () => {
  const info = new Map([['o', { title: 'open', at: 1 }]]);
  const dl = [{ sessionId: 'x', type: 'Explore', description: 'map the repo', doneAt: 5, isOk: true }, { sessionId: 'o', type: 'general', description: '', doneAt: 9, isOk: false }];
  const rows = CTLS.projectRows([{ sid: 'o', main: true }], [], info, false, dl, []);
  assert.deepEqual(rows.map((r) => r.sid), ['o', 'x']);
  assert.deepEqual([rows[0].today, rows[0].workers, rows[0].failed, rows[0].list[0].name], [undefined, 1, 1, 'general']);
  assert.deepEqual([rows[1].title, rows[1].canOpen, rows[1].today], ['map the repo', false, true]);
  assert.equal(CTLS.todayRows([{ sessionId: 'y', doneAt: 1 }], new Map())[0].title, 'Session');
  const many = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 15; j++) many.push({ sessionId: 's' + i, type: 't', doneAt: j, isOk: true });
  assert.equal(CTLS.projectRows([], [], new Map(), false, many, []).length, 30);
  assert.equal(CTLS.closedCount(many), 600);
  assert.ok(W.CTL_CAPS.includes('workers-closed'));
});

test('v3.209 the wire keeps closedCount, canOpen and workers on open rows; main.js sends the count', () => {
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', closedCount: 600, proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', closedCount: 600, sessions: [
    { sid: 'o', title: 't', at: 1, workers: 2, failed: 1, list: [{ name: 'n', desc: 'd', state: 'done', at: 1 }] }, { sid: 'x', title: 't', at: 1, today: true, workers: 1, canOpen: false }] } });
  assert.equal(ok.closedCount, 600); assert.equal(ok.proj.closedCount, 600);
  assert.deepEqual([ok.proj.sessions[0].workers, ok.proj.sessions[0].list.length, ok.proj.sessions[1].canOpen], [2, 1, false]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8'), /CTLS\.closedCount\(today/);
});

test('the wire keeps workers and the list on a running row', () => {
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'working', sessions: [
    { sid: 'r1', title: 't', at: 5, running: true, workers: 2, failed: 1, list: [{ name: 'n', desc: 'd', state: 'running', at: 1 }] }] } });
  const r = ok.proj.sessions[0];
  assert.deepEqual([r.running, r.workers, r.failed, r.list.length, r.list[0].state], [true, 2, 1, 1, 'running']);
});

test('canOpen:false rows go only to a phone with cap workers-closed', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /\.filter\(\(x\) => workersClosed \|\| x\.canOpen !== false\)/);
  assert.match(src, /workersToday && workersClosed \? CTLS\.closedCount/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'link.js'), 'utf8'), /workersClosed: this\.peerHas\(d\.pub, 'workers-closed'\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'link-host.js'), 'utf8'), /workersClosed: workersClosed === true/);
  const rows = CTLS.projectRows([], [], new Map(), false, [{ sessionId: 'x', doneAt: 5, isOk: true }], []);
  assert.equal(rows[0].canOpen, false);
  assert.equal(rows.filter((x) => x.canOpen !== false).length, 0);
});

test('a row lists up to WORKER_LIST_MAX workers and the wire keeps as many', () => {
  assert.equal(CTLS.WORKER_LIST_MAX, 40);
  const dl = [];
  for (let i = 0; i < 55; i++) dl.push({ sessionId: 'd1', type: 't', description: 'n' + i, doneAt: 10 + i, isOk: true });
  const rows = CTLS.projectRows([], [], new Map([['d1', { title: 'x', at: 5 }]]), false, dl, []);
  assert.equal(rows[0].workers, 55); assert.equal(rows[0].list.length, 40);
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', sessions: rows } });
  assert.equal(ok.proj.sessions[0].list.length, 40);
});

test('a worker row carries its agent id (aid) through rows and the wire; bad ids are dropped', () => {
  const dl = [{ id: 'a1b2c3', sessionId: 'd1', type: 't', description: 'ok', doneAt: 5, isOk: true }, { id: '../x', sessionId: 'd1', type: 't', description: 'bad', doneAt: 4, isOk: true }];
  const rows = CTLS.projectRows([], [], new Map([['d1', { title: 'x', at: 5 }]]), false, dl, []);
  assert.equal(rows[0].list[0].aid, 'a1b2c3'); assert.equal(rows[0].list[1].aid, undefined);
  const ok = W.validateCtl({ t: 'ctl-proj', id: 'a1', project: 'p1', proj: { id: 'p1', name: 'P', engine: 'claude', status: 'idle', sessions: [{ ...rows[0], list: [...rows[0].list, { state: 'done', at: 1, aid: 'A/../b', name: 'n', desc: '' }] }] } });
  assert.equal(ok.proj.sessions[0].list[0].aid, 'a1b2c3');
  assert.equal(ok.proj.sessions[0].list[2].aid, undefined);
});

test("cap 'sess-agent' is advertised; sess-open takes only a plain worker id and agentFile builds no path from a bad one", () => {
  assert.ok(W.CTL_CAPS.includes('sess-agent'));
  const CORE = require('../src/link-core.js'); const CHAT = require('../src/chat.js');
  const base = { t: 'sess-open', id: 'i1', project: 'p1' };
  assert.equal(CORE.validateMessage({ ...base, agent: 'a1b2c3' }).agent, 'a1b2c3');
  assert.equal(CORE.validateMessage({ ...base, agent: '../../etc/passwd' }), null);
  assert.equal(CORE.validateMessage({ ...base, agent: 'A1' }), null);
  assert.equal(CHAT.agentFile('/h/s.jsonl', 'a1b2c3'), '/h/s/subagents/agent-a1b2c3.jsonl');
  assert.equal(CHAT.agentFile('/h/s.jsonl', '../x'), null);
});

test('Studio worker resolver (CHAT.workerFile): worker file, parent fallback, no path from a bad id or session', () => {
  const CHAT = require('../src/chat.js');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-worker-'));
  try {
    fs.writeFileSync(path.join(dir, 's1.jsonl'), '{}\n');
    fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 's1', 'subagents', 'agent-a1b2c3.jsonl'), '{}\n');
    assert.deepEqual(CHAT.workerFile([dir], 's1', 'a1b2c3'), { file: path.join(dir, 's1', 'subagents', 'agent-a1b2c3.jsonl'), agent: true });
    assert.deepEqual(CHAT.workerFile([dir], 's1', 'zzz'), { file: path.join(dir, 's1.jsonl'), agent: false });   // missing worker file: the parent
    assert.deepEqual(CHAT.workerFile([dir], 's1', '../x'), { file: path.join(dir, 's1.jsonl'), agent: false });
    assert.equal(CHAT.workerFile([dir], '../s1', 'a1b2c3'), null);
    assert.equal(CHAT.workerFile([dir], 'nope', 'a1b2c3'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  assert.ok(/ipcMain\.handle\('studio:workerRead'/.test(main) && /CHAT\.workerFile\(/.test(main));
  assert.ok(/workerRead:/.test(fs.readFileSync(path.join(__dirname, '../preload.js'), 'utf8')));
});
