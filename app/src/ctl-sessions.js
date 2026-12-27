// The project screen of a paired phone: which sessions are listed as running, and where a message goes. Pure
// functions (no Electron), tested with node --test.
'use strict';

/**
 * The rows of a phone's project screen: the project's current session first, then the recent ones, newest first.
 * `running` is a turn in progress right now (`busy`), never merely an open tab: an idle tab still holds its session
 * but the phone must list it under "Recent".
 * @param {{ main?: string, mainTitle?: string, busy?: boolean, recent?: { id: string, title?: string, prompt?: string, at?: number }[], now?: number, valid?: (sid: string) => boolean }} o
 */
function sessionRows({ main = '', mainTitle = '', busy = false, recent = [], now = Date.now(), valid = () => true } = {}) {
  const out = [];
  if (main) out.push({ sid: main, title: String(mainTitle || 'Current session').slice(0, 80), at: now, running: Boolean(busy), main: true });
  for (const s of recent) if (s.id !== main && valid(s.id)) out.push({ sid: s.id, title: String(s.title || s.prompt || '').slice(0, 80), at: Number(s.at) || 0, running: false, main: false });
  return out.slice(0, 30);
}

/** The member a session belongs to (a desk), as optional row fields `staff` (name) and `role`; none for a plain session. */
function memberFields(o) {
  const staff = typeof o?.staff === 'string' ? o.staff.trim().slice(0, 80) : '';
  if (!staff) return {};
  const role = typeof o.role === 'string' ? o.role.trim().slice(0, 80) : '';
  return { staff, ...(role ? { role } : {}) };
}

/**
 * The session an open tab is on: the first non-empty candidate, live ones first. A tab whose process has not named its
 * session (no pid file under the project's current account, e.g. after an account switch) is still a running tab, so it
 * falls back to what the app saved for it instead of dropping off the phone.
 * @param {...(string | null | undefined)} candidates already validated session ids
 */
function tabSessionId(...candidates) {
  return candidates.find((c) => typeof c === 'string' && c !== '') || '';
}

/** A chat's title on the phone: the person's name for it, else its transcript's title or first prompt, else the fallback. */
function chatTitle(sid, names = {}, info = null, fallback = '') {
  return String(names[sid] || info?.title || info?.prompt || fallback || '').slice(0, 80);
}

/** The phone's list: only the sessions open on the desktop (one row per open tab, main first), never history. */
function openSessionRows(open = [], now = Date.now()) {
  const seen = new Set();
  const out = [];
  for (const o of open) {
    if (!o || !o.sid || seen.has(o.sid)) continue;
    seen.add(o.sid);
    const row = { sid: o.sid, title: String(o.title || (o.main ? 'Current session' : 'Session')).slice(0, 80), at: now, running: Boolean(o.busy), main: Boolean(o.main), ...memberFields(o) };
    if (o.main) out.unshift(row); else out.push(row);
  }
  return out.slice(0, 30);
}

/**
 * v3.206 The sleeping tabs of a project (no process, a saved session id) as phone rows: `sleeping: true`, never running,
 * title and last activity from the session's transcript listing. A session already listed as open is skipped.
 * @param {{ sid?: string }[]} asleep one per sleeping tab
 * @param {Map<string, { title?: string, prompt?: string, at?: number }>} info the transcript listing by session id
 * @param {Set<string>} [taken] session ids already listed
 */
function sleepingRows(asleep = [], info = new Map(), taken = new Set()) {
  const out = [];
  const seen = new Set(taken);
  for (const a of asleep) {
    if (!a || !a.sid || seen.has(a.sid)) continue;
    seen.add(a.sid);
    const row = info.get(a.sid);
    if (!row) continue;   // a tab in another folder or account: this project's history does not hold it, so the phone could not open it
    out.push({ sid: a.sid, title: String(row.title || row.prompt || 'Session').slice(0, 80), at: Number(row.at) || 0, running: false, main: false, sleeping: true, ...memberFields(a) });
  }
  return out;
}

/**
 * v3.209 Groups today's workers by session: delivered ones (`deliveries`, the persisted today log) and running ones.
 * Each group: `workers` (count), `failed`, `last` (newest timestamp), `list` ({ name, desc, state, at }, sorted, uncapped).
 * @param {{ sessionId: string, doneAt: number, isOk?: boolean }[]} deliveries today's deliveries of ONE project
 */
function groupWorkers(deliveries = [], running = []) {
  const bySid = new Map();
  const group = (sid) => bySid.get(sid) || bySid.set(sid, { workers: 0, failed: 0, last: 0, list: [], first: '' }).get(sid);
  const AGENT_ID = /^[a-z0-9]{1,40}$/;
  const item = (d, state, at) => ({ ...(AGENT_ID.test(String(d.id || '')) ? { aid: String(d.id) } : {}), name: String(d.type || 'worker').slice(0, 40), desc: String(d.description || '').replace(/\s+/g, ' ').slice(0, 80), state, at: Number(at) || 0 });
  for (const d of deliveries) {
    if (!d || !d.sessionId) continue;
    const g = group(d.sessionId);
    g.workers += 1;
    if (d.isOk === false) g.failed += 1;
    g.last = Math.max(g.last, Number(d.doneAt) || 0);
    g.list.push(item(d, d.isOk === false ? 'failed' : 'done', d.doneAt));
  }
  for (const d of running) {
    if (!d || !d.sessionId) continue;
    const g = group(d.sessionId);
    g.workers += 1;
    g.last = Math.max(g.last, Number(d.spawnAt) || 0);
    g.list.push(item(d, 'running', d.spawnAt));
  }
  for (const g of bySid.values()) {
    g.list.sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || b.at - a.at);
    g.first = (g.list.find((w) => w.desc) || {}).desc || '';
  }
  return bySid;
}

/** Workers listed per row (the byte cap below still trims the later rows). */
const WORKER_LIST_MAX = 40;
const workerFields = (g) => ({ workers: Math.min(g.workers, 999), failed: Math.min(g.failed, 999), list: g.list.slice(0, WORKER_LIST_MAX) });

/**
 * v3.208 Sessions whose workers delivered today, as phone rows: `today: true`, `workers` (deliveries), `failed`
 * (deliveries that did not end ok), never running or main. Newest delivery first; a session already listed (`taken`) is
 * skipped here (projectRows attaches its workers to the listed row instead).
 * v3.209 A session the project's history does not hold is no longer dropped: its title falls back to the first delivery's
 * description, then 'Session', and the row carries `canOpen: false` (its transcript cannot be opened).
 * @param {{ sessionId: string, doneAt: number, isOk?: boolean }[]} deliveries today's deliveries of ONE project
 */
function todayRows(deliveries = [], info = new Map(), taken = new Set(), running = []) {
  const groups = groupWorkers(deliveries, running);
  return [...groups].filter(([sid]) => !taken.has(sid)).sort((a, b) => b[1].last - a[1].last).map(([sid, g]) => {
    const row = info.get(sid);
    const title = row ? (row.title || row.prompt || 'Session') : (g.first || 'Session');
    return { sid, title: String(title).slice(0, 80), at: g.last, running: false, main: false, today: true, ...(row ? {} : { canOpen: false }), ...workerFields(g) };
  });
}

/** v3.209 The true number of today's ended (delivered) workers of a project: not capped by the 12-item list or the 30-row cap. */
function closedCount(deliveries = []) {
  let n = 0;
  for (const d of deliveries) if (d && d.sessionId) n += 1;
  return n;
}

/**
 * The phone's Closed rows, the same list as Studio's Closed section: every closed entry becomes a `closed: true` row.
 * A closed session that already has a row (its workers delivered today) keeps that row, flagged closed, so its ended
 * workers stay on it and it leaves the Recent list; the rest are appended. Only today rows are flagged (not open or
 * sleeping ones). `added` counts every closed session row, flagged or appended; the ended workers are counted apart.
 * @param {object[]} shown the rows built so far
 * @param {{ sessionId: string, title?: string, at: number }[]} entries Studio's closed entries of the project, any order
 * @param {(entry: { sessionId: string, staffId?: string }) => object} fieldsOf extra row fields of an appended row (canOpen, staff, role)
 */
function mergeClosed(shown = [], entries = [], fieldsOf = () => ({}), limit = 20) {
  const byId = new Map(shown.map((r) => [r.sid, r]));
  const out = shown.slice();
  let added = 0;
  for (const x of [...entries].sort((a, b) => b.at - a.at).slice(0, limit)) {
    const row = byId.get(x.sessionId);
    if (row) {
      if (row.today && !row.running && !row.main) { out[out.indexOf(row)] = { ...row, closed: true }; added += 1; }
      continue;
    }
    out.push({ sid: x.sessionId, title: x.title || '', at: x.at, running: false, main: false, closed: true, ...fieldsOf(x) });
    added += 1;
  }
  return { rows: out, added };
}

/** The phone's full list: open rows, then (cap 'sleep') the sleeping ones, then (cap 'workers-today') today's worker sessions, within the 30-row cap. Workers of an open or sleeping session ride on its own row. */
function projectRows(open = [], asleep = [], info = new Map(), withSleeping = false, today = null, running = []) {
  const openRows = openSessionRows(open);
  let rows = withSleeping ? openRows.concat(sleepingRows(asleep, info, new Set(openRows.map((x) => x.sid)))) : openRows;
  if (!Array.isArray(today)) return capBytes(rows.slice(0, 30));
  const groups = groupWorkers(today, running);
  rows = rows.map((r) => (groups.has(r.sid) ? { ...r, ...workerFields(groups.get(r.sid)) } : r));
  return capBytes(rows.concat(todayRows(today, info, new Set(rows.map((x) => x.sid)), running)).slice(0, 30));
}

const ROWS_BYTES = 40000;   // a link frame holds 64 KB: past this budget the later rows keep their counts but lose their worker lists
/** Drops the `list` of rows once the serialized rows reach ROWS_BYTES (never the row itself, never its counts). */
function capBytes(rows) {
  let size = 0;
  return rows.map((r) => {
    size += JSON.stringify(r).length;
    if (size <= ROWS_BYTES || !r.list) return r;
    size -= JSON.stringify(r).length;
    const { list: _l, ...rest } = r;
    size += JSON.stringify(rest).length;
    return rest;
  });
}

/**
 * The open engine tabs of a project with the transcript session each one is on. Every tab resolves its own session
 * (its live session first, else the one its pid file names); a tab with none yet is skipped, never another tab's.
 * @param {string[]} ptyIds the project's pty ids, main tab first
 * @template {{ sid?: string }} T
 * @param {(pid: string) => T | null | undefined} lookup the tab's facts, or none when it is not open
 * @param {string} mainId
 * @returns {(T & { pid: string, main: boolean })[]}
 */
function collectOpen(ptyIds = [], lookup = () => null, mainId = '') {
  const out = [];
  for (const pid of ptyIds) {
    const o = lookup(pid);
    if (o && o.sid) out.push({ ...o, pid, main: pid === mainId });
  }
  return out;
}

/**
 * What a phone's "new session" message does: 'start' = begin a fresh session with it as the first prompt (no tab, or
 * a tab that can be replaced without losing a turn), 'wait' = the tab is mid-turn, try again when it is idle, 'normal'
 * = not a new-session message (typed into the current session as before).
 * @param {{ fresh?: boolean, hasTab: boolean, idle: boolean }} o
 */
function freshPlan({ fresh = false, hasTab, idle }) {
  if (!fresh) return 'normal';
  if (!hasTab) return 'start';
  return idle ? 'start' : 'wait';
}

/**
 * Whether a tab may be replaced by a phone's new session: a GUI chat tab by its own state (no open ask, no turn running;
 * its pid file is not consulted, a tab with no session yet is idle), a terminal tab by its idle pid-file session.
 * @param {{ gui?: boolean, asks?: number, busy?: boolean, pidIdle?: boolean }} o
 */
function tabIdle({ gui = false, asks = 0, busy = false, pidIdle = false } = {}) {
  return gui ? !(asks > 0 || busy) : Boolean(pidIdle);
}

module.exports = { WORKER_LIST_MAX, tabSessionId, chatTitle, projectRows, sleepingRows, todayRows, closedCount, mergeClosed, collectOpen, openSessionRows, sessionRows, freshPlan, tabIdle };
