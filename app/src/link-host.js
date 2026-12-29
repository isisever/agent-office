// Device link (contract v3.28): the main-process host. Keeps the key pair and pair secrets encrypted with
// Electron safeStorage (OS keychain), the trust list in userData/link/devices.json, delivers remote commands into
// the owning project's boss tab (queued while it is busy), logs every received command, and bridges to the renderer.
'use strict';
const fs = require('fs');
const { renameRetry } = require('./sealed.js');
const path = require('path');
const os = require('os');
const HM = require('./handoff-mcp.js');
const C = require('./link-core.js');
const TF = require('./task-files.js');
const S = require('./sealed.js');
const CHAT = require('./chat.js');
const H = require('./handoff.js');
const HS = require('./handoff-stream.js');
const crypto = require('crypto');
const SJ = require('./sync-jobs.js');
const { createLoginRelay } = require('./login-relay.js');
const { ctlOpVoiceArgs } = require('./voice-log.js');   // the phone's voice flag and ctl-voice sender reach ctlOp (dropped here before 1.2.7)

const QUEUE_MAX = 5;                    // waiting commands per project
const QUEUE_TTL_MS = 30 * 60 * 1000;    // a command that waited this long is dropped ('expired')
const UNATTENDED = 'trusted-unattended';   // v3.97 commands.log marker: taken for a project that answers or skips its prompts, because the device is trusted
const STOPPED_HERE_MS = 10 * 60 * 1000;   // v3.99 a project the person here stopped is not started for another device's task this long
const RESETTABLE = new Set(['keys-decrypt', 'keys-format', 'keys-file']);   // v3.106 states the Reset button repairs
// v3.106 what a reset moves aside: keys.bin first and its marker right after (a rollback covers a failure between
// them), then own.bin and its marker, the pairings and leftover temp files
const SET_ASIDE = ['keys.bin', 'keys.bin.ao1', 'own.bin', 'own.bin.ao1', 'devices.json', 'keys.bin.tmp', 'own.bin.tmp'];
const SELF = 'self';                    // v3.35 the device of a task dispatched to a project of this machine
const REPORT_POLL_MS = 5000;
const REPORT_DEBOUNCE_MS = 150;   // v3.126 a burst of writes in the reports dir is one scan
const REVIVE_MAX = 3;                    // v3.46 amendment: an HQ task wakes/starts its gone boss at most this often
const REVIVE_STALE_MS = 10 * 60 * 1000;  // a budget untouched this long starts over
const REVIVE_GAP_MS = 60 * 1000;          // between the start tries of one budget (and the first one after the person's own stop, see pump)
const REVIVE_SETTLE_MS = 3000;            // v3.104 a stopped (not asleep) tab may still be shutting down: its first start waits this long
const PUMP_MS = 1500;
const STARTING_MS = 20 * 1000;
/**
 * v3.126 a tab that is 'starting' (no first prompt yet) while HQ's task waits for it → 'restart' (main restarts it with
 * the task as its first prompt) or 'wait'. A desk HQ started itself restarts at once; any other tab after STARTING_MS.
 * A desk that waits on its project's lock (`locked`) never restarts: the lock holds on every path.
 */
function startingAction({ since, now, hqDesk = false, locked = false }) {
  if (locked) return 'wait';
  return now - since >= (hqDesk ? 0 : STARTING_MS) ? 'restart' : 'wait';
}              // v3.83 amendment: a tab 'starting' this long gets HQ's task as its first prompt
const REVIVE_SEEN_MS = 3500;               // a gap longer than ~2 pump ticks between gone-sightings = a new gone spell

/**
 * @param {{ app: any, safeStorage: any, ipcMain: any, send: (ch: string, ...a: any[]) => void,
 *   notify: (title: string, body: string) => void, T: (k: string, v?: any) => string,
 *   projects: () => { id: string, name: string, engine: string }[],
 *   tabState: (projectId: string) => 'ready' | 'busy' | 'starting' | 'gone', type: (projectId: string, text: string, o?: { taskId?: string }) => boolean | void,   // false: not typed
 *   ensureFirewall?: () => Promise<unknown>,   // Windows: make sure the P2P firewall rule exists (src/win-firewall.js)
 *   loginOf?: (projectId: string) => 'in' | 'out' | 'unknown', reportsDir?: string,
 *   answersPrompts?: (projectId: string) => boolean, confirmPair?: (device: string) => Promise<boolean>,   // v3.101 the pairing dialog on this machine
 *   hqSessionOf?: () => { file?: string, reason?: string },   // v3.121 the HQ transcript a controller reads
 *   ctlHq?: (text: string, o: { device: string, id: string }) => boolean | string | void | Promise<boolean | string | void>, ctlReports?: (limit: number) => any[] | Promise<any[]>, ctlBoard?: (limit: number) => any[] | Promise<any[]>,   // v3.121 phone controller
 *   onReport?: (r: { id: string, machine: string, pub: string, report: any }) => void,
 *   asleep?: (projectId: string) => boolean, attentionOf?: (projectId: string) => string,   // v3.48 why a device's task waits / needs approval
 *   stoppedHere?: (projectId: string) => number,   // v3.99 when the person at this machine last stopped that project themselves (0: never)
 *   manage?: (op: 'start' | 'wake' | 'sleep' | 'stop', projectId: string) => { ok: boolean, reason?: string } | Promise<{ ok: boolean, reason?: string }>,
 *   loginRelay?: { spawn: (account: any, id: string, devicePub?: string) => any, accounts: () => any[], checkAuth: (account: any) => Promise<{ ok: boolean, email?: string }>, localBusy?: (accountId: string) => boolean },
 *   openExternal?: (url: string) => void,
 *   handoff?: { describe: (projectId: string) => any, release: (projectId: string) => void, lock: (projectId: string, on: boolean) => void,
 *     confirmPush: (project: string, url: string) => Promise<boolean>, confirmKeep: (project: string, device: string) => Promise<boolean>,
 *     target: (dir: string) => { root: string, memoryDir: string, factsFile: string, accountId?: string },
 *     adopt: (o: { dir: string, settings: any, sessionIds: string[], accountId?: string }) => void, pickFolder: (defaultPath: string) => Promise<string | null> } }} d
 */
/** v3.46 the ids of local tasks awaiting a report, kept across restarts (userData/link/local-tasks.json, 0600). */
function loadTaskIds(file) {
  try { const a = JSON.parse(fs.readFileSync(file, 'utf8')); return new Set(Array.isArray(a) ? a.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x)).slice(-200) : []); } catch { return new Set(); }
}
function saveTaskIds(file, set) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(`${file}.tmp`, JSON.stringify([...set].slice(-200)), { mode: 0o600 }); renameRetry(`${file}.tmp`, file); } catch { /* best effort */ }
}
/** Queue-wait limit of one command: its own (an HQ task: 4 h at most) or the default 30 min. */
const ttlOf = (c) => (Number.isFinite(c.ttl) && c.ttl > 0 ? Math.min(c.ttl, 4 * 3600 * 1000) : QUEUE_TTL_MS);

function setupLink(d) {
  const dir = path.join(d.app.getPath('userData'), 'link');
  const keysFile = path.join(dir, 'keys.bin');
  const ownFile = path.join(dir, 'own.bin');   // v3.101 the own record: a second sealed file that an older app never rewrites
  const devicesFile = path.join(dir, 'devices.json');
  const logFile = path.join(dir, 'commands.log');
  const manageLog = path.join(dir, 'manage.log');   // v3.33 every project action a device asked for
  const handoffLog = path.join(dir, 'handoff.log');
  const sessLog = path.join(dir, 'sessions.log');   // v3.100 who read which project's session, and when (never what)
  const readers = new Map();             // v3.100 subscription key → { key, device, project, name, file, cursor }
  let sessTimer = null;
  const ownersFile = path.join(dir, 'owners.json');
  const resultsFile = path.join(dir, 'handoff-results.json');   // the receiver's handoff outcomes (no secrets)
  const targets = new Map();             // incoming handoff id → the folder chosen for it
  const defaults = new Map();            // incoming handoff id → the folder used without asking ('' = the person picks)
  const accepted = new Map();            // incoming handoff id → { pub, name, dir, folder } of an accepted offer (a full-bundle retry of it is accepted without asking)
  const answered = new Set();            // incoming handoff ids already answered (a second click does nothing)
  let link = null;
  let relay = null;                      // v3.34 login relay host (src/login-relay.js)
  let error = null;
  let errorCode = null;                  // v3.105 e.code of the failure behind `error` (EPERM ...), shown as Details
  const queue = new Map();               // projectId → [{ id, device, text, at, reply }]

  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  function keychainOk() {
    if (!d.safeStorage.isEncryptionAvailable()) return false;
    // Linux without a keyring falls back to a hard-coded key: that is plain text in all but name
    try { if (process.platform === 'linux' && d.safeStorage.getSelectedStorageBackend() === 'basic_text') return false; } catch { /* older Electron */ }
    return true;
  }
  // v3.102 purpose binding (src/sealed.js): keys.bin and own.bin each carry the header of their own purpose. A file
  // sealed for anything else (a token store's file moved here) is refused: keys.bin then fails the link closed, own.bin
  // reads as 'bad' (every device paused). A headerless file counts once, when it parses to its schema; it is written
  // again with the header and its marker (`<file>.ao1`) at that start, and refused without the header from then on.
  const sealer = S.sealer(d.safeStorage);
  // v3.105 the state is set where the failure happens (fail), so the person and commands.log say which step broke.
  // Logged: the state, e.code and e.message only, never file contents or keys.
  function fail(state, e) {
    if (error) return;
    error = state;
    errorCode = e && typeof e.code === 'string' ? e.code : null;
    console.error('link:', state, errorCode || '', e && e.message);
    try {
      if (S.plainDir(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), event: 'link-start-failed', state, code: errorCode, message: C.cleanLine(String(e && e.message), 200) })}\n`, { mode: 0o600 });
      }
    } catch { /* best effort */ }
  }
  function guard(state, fn) { try { return fn(); } catch (e) { fail(state, e); throw e; } }
  function loadKeys() {
    if (!S.plainDir(dir)) { const e = new Error('the link folder is not a plain folder'); fail('keys-file', e); throw e; }
    if (!S.present(keysFile)) {
      const kp = require('hyperdht').keyPair();
      return { publicKey: kp.publicKey, secretKey: kp.secretKey, secrets: {}, own: [], ownV: C.OWN_VERSION, ctl: [], fresh: true };
    }
    let got;
    try { got = sealer.openFile(keysFile, S.PURPOSE.LINK_KEYS, S.linkKeysText); } catch (e) { fail(e && e.sealStage === 'decrypt' ? 'keys-decrypt' : e && e.sealStage === 'file' ? 'keys-file' : 'start', e); throw e; }
    if (!got) { const e = new Error('the keys file is not a link keys file'); fail('keys-format', e); throw e; }
    const k = guard('keys-format', () => JSON.parse(got.payload));
    if (!S.isLinkKeys(k)) { const e = new Error('the keys file is malformed'); fail('keys-format', e); throw e; }
    return { publicKey: Buffer.from(k.publicKey, 'hex'), secretKey: Buffer.from(k.secretKey, 'hex'), secrets: k.secrets || {}, own: k.own, ownV: k.ownV, ctl: Array.isArray(k.ctl) ? k.ctl : [], rd: Array.isArray(k.rd) ? k.rd : [], rdc: Array.isArray(k.rdc) ? k.rdc : [], legacy: got.legacy };
  }
  /**
   * v3.101 The own record (own.bin, keychain-encrypted like keys.bin): the migration marker with the current own and
   * paused sets. An older app rewrites keys.bin without the marker and knows nothing of this file, so it is what tells
   * a rolled-back keys.bin from a first upgrade. → state 'none' (no file), 'bad' (unreadable or malformed) or 'ok'.
   * v3.102: a record without the header of its purpose (or with another one's) is 'bad'; `legacy`: it had no header yet.
   * @returns {{ state: 'none' | 'bad' | 'ok', own: string[], ctl?: string[], rd?: string[], rdc?: string[], legacy?: boolean }} own: the keys the record lists as own (empty unless 'ok')
   */
  function loadOwnRecord() {
    if (!S.present(ownFile)) return { state: 'none', own: [], ctl: [] };
    try {
      const got = sealer.openFile(ownFile, S.PURPOSE.LINK_OWN, S.ownRecordText);
      if (!got) return { state: 'bad', own: [] };
      const r = JSON.parse(got.payload);
      if (!S.isOwnRecord(r) || r.v !== C.OWN_VERSION) return { state: 'bad', own: [] };
      return { state: 'ok', own: r.own.filter((k) => C.isHex(k, 32)), ctl: Array.isArray(r.ctl) ? r.ctl.filter((k) => C.isHex(k, 32)) : [], rd: Array.isArray(r.rd) ? r.rd.filter((k) => C.isHex(k, 32)) : [], rdc: Array.isArray(r.rdc) ? r.rdc.filter((k) => C.isHex(k, 32)) : [], legacy: got.legacy };
    } catch { return { state: 'bad', own: [] }; }
  }
  // v3.121 written only when a phone is paired: without one both files keep the exact bytes of earlier versions
  const ctlSet = (devices) => ({ ...(C.ctlKeys(devices).length ? { ctl: C.ctlKeys(devices) } : {}), ...(C.rdKeys(devices).length ? { rd: C.rdKeys(devices) } : {}), ...(C.noClipKeys(devices).length ? { rdc: C.noClipKeys(devices) } : {}) });   // rdc: clipboard-off devices   // v3.212 rd: the devices allowed to remote-control this machine
  function save({ name, devices, secrets }) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!S.plainDir(dir)) throw new Error('the link folder is not a plain folder');
    // the own record first: were the two files ever to disagree, the device reads as paused (start() takes what both say)
    // v3.121 the paired phone controllers are sealed in both files the same way, in their own set `ctl`
    const record = { v: C.OWN_VERSION, own: C.ownKeys(devices), paused: devices.filter((x) => x.own !== true && x.kind !== 'controller').map((x) => x.pub), ...ctlSet(devices) };
    sealer.writeFile(ownFile, S.PURPOSE.LINK_OWN, JSON.stringify(record));
    // v3.101 (the v3.97 sealing) the keys of the devices that are `own` are sealed here with the migration marker:
    // devices.json alone (a plain file) can neither resume a paused device nor run the migration again
    const keys = { publicKey: link.pub, secretKey: C.hex(link.keyPair.secretKey), secrets, own: C.ownKeys(devices), ownV: C.OWN_VERSION, ...ctlSet(devices) };
    sealer.writeFile(keysFile, S.PURPOSE.LINK_KEYS, JSON.stringify(keys));
    fs.writeFileSync(devicesFile, JSON.stringify({ name, devices }, null, 2), { mode: 0o600 });
  }

  function start() {
    if (link || error) return link;
    if (!keychainOk()) { error = 'no-keychain'; return null; }
    try {
      const keys = loadKeys();
      const saved = readJson(devicesFile) || {};
      // v3.101 files with neither marker (keys.bin without ownV and no own record) are from before "a paired device is
      // my own computer": every device paired then becomes `own` once, here, and both markers are sealed right away.
      // keys.bin alone losing its marker (an older copy put back, or an older app that rewrote it) is NOT that: the own
      // record then decides, and a device it does not list as own stays paused. An unreadable record pauses them all.
      const rec = keys.fresh ? { state: 'none', own: [], legacy: false } : loadOwnRecord();
      const marked = keys.ownV === C.OWN_VERSION;
      const migrate = !keys.fresh && !marked && rec.state === 'none';
      const moved = migrate ? C.migrateOwn(saved.devices, keys.secrets) : null;
      const sealedOwn = Array.isArray(keys.own) ? keys.own : [];
      const ownSet = rec.state === 'bad' ? [] : rec.state === 'none' ? sealedOwn : marked ? sealedOwn.filter((k) => rec.own.includes(k)) : rec.own;
      link = new C_Link({ keyPair: { publicKey: keys.publicKey, secretKey: keys.secretKey }, name: saved.name || os.hostname().replace(/\.local$/, ''), devices: moved ? moved.devices : C.sealOwn(saved.devices, ownSet, rec.state === 'ok' ? (keys.ctl || []).filter((k) => (/** @type {any} */ (rec).ctl || []).includes(k)) : [], rec.state === 'ok' ? (keys.rd || []).filter((k) => (/** @type {any} */ (rec).rd || []).includes(k)) : [], [...new Set([...(keys.rdc || []), ...(/** @type {any} */ (rec).rdc || [])])]), secrets: keys.secrets, resultsFile, reportsFile: path.join(dir, 'reports-out.json'), tasksFile: path.join(dir, 'tasks-out.json'), seenFile: path.join(dir, 'tasks-seen.json'), app: typeof d.app.getVersion === 'function' ? d.app.getVersion() : '', teamOn: () => Boolean(d.teamOn?.()) });
      link.confirmPair = async (name) => { const ok = d.confirmPair ? (await d.confirmPair(name)) === true : false; if (ok) wantP2pRule(); return ok; };   // no dialog wired = no pairing
      link.on('persist', save);
      if (d.push) {   // phone push (src/phone-push.js): push-token / push-off / app-state, a dropped link, an unpaired phone
        link.on('push', (pub, m) => { try { d.push.handle(pub, m); } catch { /* silent */ } });
        link.on('push-drop', (pub) => { try { d.push.onDisconnect(pub); } catch { /* silent */ } try { d.ctlAttachDrop?.(pub); } catch { /* silent */ } });
        link.on('push-unpair', (pub) => { try { d.push.onUnpair(pub); } catch { /* silent */ } });
      }
      link.on('own', () => pump());   // v3.101 a paused device's queued entries are refused now
      // both files carry the marker and the same sets from here on (v3.102: and the header of their purpose)
      if (keys.fresh || !marked || rec.state !== 'ok' || keys.legacy || rec.legacy) guard('keys-save', () => link.persist());
      const ownLog = (event, more = {}) => { try { fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), event, ...more })}\n`, { mode: 0o600 }); } catch { /* best effort */ } };
      if (rec.state === 'bad') { console.error('link: the own record (own.bin) is unreadable, every device is paused'); ownLog('own-record-unreadable'); }
      else if (!keys.fresh && !marked && !migrate) ownLog('own-restored', { devices: link.devices.filter((x) => C.isOwn(link.devices, link.secrets, x.pub)).map((x) => x.name) });
      if (moved) {
        try { fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), event: 'own-migration', devices: moved.names })}\n`, { mode: 0o600 }); } catch { /* best effort */ }
        // one time, non-blocking: the person is told which computers now have full access here
        if (moved.names.length) { try { d.notify(d.T('main.ownMigrated', { names: moved.names.join(', ') }), ''); } catch { /* best effort */ } }
      }
      link.on('change', push);
      link.on('remote', onRemote);
      link.on('command', onCommand);
      link.on('proj-op', onProjOp);
      link.on('sess-open', onSessOpen);       // v3.100 a device reads one of our sessions
      link.on('sess-closed', onSessClosed);
      link.on('sess-older', onSessOlder);     // v3.207 a phone asks for one page of older messages
      link.on('sess-items', (m) => d.send('link:sess', m));               // v3.100 a session this machine reads
      link.on('sess-end', (m) => d.send('link:sess', { ...m, end: true }));
      link.on('task-cancel', onTaskCancel);   // v3.48
      // v3.121 a phone controller types an HQ turn / asks for the reports; no host callback = refused ('no-hq') / none
      if (d.ctlHq) link.on('ctl-hq', ({ device, id, text, reply, late }) => {
        clog({ device: device.name, project: 'hq', firstLine: C.cleanLine(text.split(/\r?\n/)[0], 120) });
        // ctlHq → 'queued' | a refusal reason ('busy', 'no-hq'); false = 'busy' (older callers)
        Promise.resolve().then(() => d.ctlHq?.(text, { device: device.name, id, late })).then((r) => {
          const why = r === false ? 'busy' : typeof r === 'string' && r !== 'queued' ? r : '';
          reply(why ? 'rejected' : 'queued', why || undefined);
        }, () => reply('rejected', 'failed'));
      });
      if (d.ctlAttach) link.on('ctl-attach', ({ device, msg, reply }) => { Promise.resolve().then(() => d.ctlAttach(device.pub, msg)).then((r) => reply(r), () => reply('failed')); });
      if (d.ctlOp) link.on('ctl-op', ({ device, op, project, text, fresh, member, sid, attachments, task, askId, answer, late, delivered, reply, voice, voiceSay, vturn }) => { const va = op === 'send' ? ctlOpVoiceArgs({ voice, voiceSay, vturn, project, sid, text }, d.voiceLog || null) : {}; Promise.resolve().then(() => d.ctlOp(op, project, { text, fresh, member, sid, attachments, device: device?.pub, askId, answer, late, delivered, task, ...va })).then((r) => reply(r), () => reply('failed')); });
      if (d.ctlVpnCode) link.on('ctl-vpn-code', ({ req, code, reply }) => { Promise.resolve().then(() => d.ctlVpnCode(req, code)).then((r) => reply(r), () => reply('failed')); });
      if (d.ctlVpn) d.ctlVpn((list) => link.setVpnAsks(list));   // the app calls this with its open VPN code requests whenever they change
      if (d.ctlAccounts) d.ctlAccounts((rows) => link.setAccounts(rows));   // the app calls this with its accounts' quota rows whenever they change
      if (d.ctlVpnCancel) link.on('ctl-vpn-cancel', ({ req, reply }) => { Promise.resolve().then(() => d.ctlVpnCancel(req)).then((r) => reply(r), () => reply('failed')); });
      if (d.ctlAway) link.on('ctl-away', ({ authed, on, reply }) => { Promise.resolve().then(() => d.ctlAway({ authed, on })).then((r) => reply(r), () => reply('failed')); });
      if (d.awayState) d.awayState((on) => link.setAway(on));   // the app calls this whenever Away mode changes
      if (d.ctlAsks) d.ctlAsks((list) => link.setCtlAsks(list));   // the app calls this with its open asks whenever they change
      if (d.ctlProj) link.on('ctl-proj', ({ project, sleeping, workersToday, workersClosed, closedRows, reply }) => { Promise.resolve().then(() => d.ctlProj(project, { sleeping: sleeping === true, workersToday: workersToday === true, workersClosed: workersClosed === true, closedRows: closedRows === true })).then((r) => reply(r?.sessions, r?.pending, r?.closedCount), () => reply([])); });
      if (d.teamChanged) d.teamChanged(() => link.setTeamChanged());   // the app calls this whenever the staff list (or team mode) changes
      if (d.ctlMachines) link.on('ctl-machines', ({ reply }) => { Promise.resolve().then(() => d.ctlMachines()).then(reply, () => reply([])); });   // cap 'machines'
      if (d.ctlMachineSend) link.on('ctl-machine-send', ({ machine, project, text, reply }) => { Promise.resolve().then(() => d.ctlMachineSend({ machine, project, text })).then(reply, () => reply({ status: 'rejected' })); });
      if (d.ctlTeam) link.on('ctl-team', ({ reply }) => { Promise.resolve().then(() => d.ctlTeam()).then(reply, () => reply([])); });   // cap 'team'
      if (d.ctlAvatar) link.on('ctl-avatar', ({ hash, reply }) => { Promise.resolve().then(() => d.ctlAvatar(hash)).then(reply, () => reply(null)); });   // cap 'team'
      if (d.ctlMembers) link.on('ctl-members', ({ project, reply }) => { Promise.resolve().then(() => d.ctlMembers?.(project)).then(reply, () => reply([])); });   // v3.210
      d.rd?.attach(link);   // v3.212 remote desktop host/viewer glue (src/rd-app.js)
      rdPair = require('./rd-pair').bindPairFlag(link);   // the pairing checkbox: asked before pairing, consumed by the first 'paired'
      if (d.ctlBoard) link.on('ctl-board', ({ limit, reply }) => { Promise.resolve().then(() => d.ctlBoard?.(limit)).then(reply, () => reply([])); });   // v3.181
      if (d.ctlReports) link.on('ctl-reports', ({ limit, reply }) => { Promise.resolve().then(() => d.ctlReports?.(limit)).then(reply, () => reply([])); });
      link.on('report', ({ device, id, report }) => d.onReport?.({ id, machine: device.name, pub: device.pub, report }));
      link.on('handoff-offer', onHandoffOffer);
      link.on('handoff-refused', ({ device, offer, reason }) => hlog({ dir: 'in', device: device.name, project: offer.name, outcome: `refused:${reason}` }));
      link.on('handoff-failed', ({ offer, reason }) => { targets.delete(offer.id); defaults.delete(offer.id); answered.delete(offer.id); hlog({ dir: 'in', project: offer.name, outcome: `failed:${reason}` }); });
      link.on('handoff-data', (x) => { applyHandoff(x).catch(() => {}); });
      link.on('handoff-late-result', onLateResult);
      link.on('handoff-status', onStatus);
      // v3.34 remote Claude login relay (host side): only when main gave a way to run `claude auth login`
      if (d.loginRelay) {
        relay = createLoginRelay({ ...d.loginRelay, logFile: path.join(dir, 'accounts.log'),
          notice: (device, label) => d.notify(d.T('main.loginRelayTitle'), d.T('main.loginRelayBody', { device, label })) });
        relay.attach(link);
      }
      // a handoff whose outcome is still unknown keeps its project locked across restarts
      for (const v of Object.values(readOwners())) if (v?.owner === 'unknown' && v.projectId) d.handoff?.lock(v.projectId, true);
      if (link.devices.length) link.ensureSwarm();
      try { d.onLink?.(link); } catch (e) { console.error('link onLink:', e?.message); }   // Meetings re-attaches its dep to every rebuilt Link
    } catch (e) {
      fail('start', e);   // no-op when a step above already set its state
      link = null;
    }
    return link;
  }
  /**
   * v3.106 keys-file is repaired by a reset only when keys.bin has the wrong shape (a folder, a symbolic link or
   * junction, anything but a regular file) inside a plain link folder; a read error on a regular file (EBUSY, EPERM,
   * EACCES, EMFILE: a scanner or indexer holding it) is transient and never resets.
   */
  function keysShapeBad() {
    if (!S.plainDir(dir)) return false;
    try { return !fs.lstatSync(keysFile).isFile(); } catch { return false; }
  }
  /** @param {string | null} state */
  const resettable = (state) => Boolean(state && RESETTABLE.has(state) && (state !== 'keys-file' || keysShapeBad()));
  const rlog = (o) => { try { fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`, { mode: 0o600 }); } catch { /* best effort */ } };
  /**
   * v3.106 Reset of a link whose keys cannot be read (keys-decrypt, keys-format, keys-file): only from the person's own
   * action (the Reset button, or Add device / Pair after the same confirm), never on its own and never while the link
   * runs. It first clears the sticky state and starts again (a locked keychain or a denied prompt may be gone now): when
   * that works nothing is reset (`recovered`). Only when the same resettable state comes back are the sealed files and
   * devices.json (whose pairings need the old secrets) MOVED, never deleted, into link/unreadable-<time>/; a move that
   * fails puts back what was already moved and keeps the error state. This machine's name is kept. Then start() makes a
   * fresh key pair; every paired device must pair again. `retryOnly`: the start again, never the reset.
   * @param {{ retryOnly?: boolean }} [o]
   * @returns {{ ok: boolean, recovered?: boolean, reason?: string, code?: string | null, folder?: string }}
   */
  function resetKeys({ retryOnly = false } = {}) {
    if (link || !error || !RESETTABLE.has(error)) return { ok: false, reason: 'not-needed' };
    const from = error;
    error = null;
    errorCode = null;
    if (start()) { rlog({ event: 'link-retry', state: from, outcome: 'recovered' }); return { ok: true, recovered: true }; }
    if (retryOnly || error !== from || !resettable(error)) return { ok: false, reason: error || 'start', code: errorCode };
    const saved = readJson(devicesFile);
    const name = saved && typeof saved.name === 'string' ? saved.name : '';
    // a free name: two resets in the same millisecond (or a planted path) take -2, -3, ... (mkdir below stays exclusive)
    const stamp = `unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    let folder = stamp;
    for (let i = 2; S.present(path.join(dir, folder)); i++) folder = `${stamp}-${i}`;
    const aside = path.join(dir, folder);
    /** @type {string[]} */
    const moved = [];
    let created = false;
    try {
      fs.mkdirSync(aside, { mode: 0o700 });   // not recursive: an existing path (or a link planted there) throws
      created = true;
      if (!fs.lstatSync(aside).isDirectory()) throw new Error('the aside folder is not a plain folder');
      // a link planted at a name is moved as the link itself (rename never follows it)
      for (const n of SET_ASIDE) { const f = path.join(dir, n); if (S.present(f)) { S.renameRetry(f, path.join(aside, n)); moved.push(n); } }
    } catch (e) {
      const code = /** @type {any} */ (e)?.code || null;
      // best effort rollback, newest first: a marked file is never left aside without its marker, nor the link half moved
      const restored = [];
      const stuck = [];
      for (const n of [...moved].reverse()) {
        try { S.renameRetry(path.join(aside, n), path.join(dir, n)); restored.push(n); } catch { stuck.push(n); }
      }
      if (created && !stuck.length) { try { fs.rmdirSync(aside); } catch { /* best effort */ } }
      rlog({ event: 'link-reset-failed', state: from, code, moved, restored, stuck, folder, message: C.cleanLine(String(/** @type {any} */ (e)?.message), 200) });
      if (stuck.length) console.error('link: reset rollback left files in', aside, stuck.join(', '));
      return { ok: false, reason: 'move', code };
    }
    if (name) { try { fs.writeFileSync(devicesFile, JSON.stringify({ name, devices: [] }, null, 2), { mode: 0o600, flag: 'wx' }); } catch { /* the name falls back to the host name */ } }
    rlog({ event: 'link-reset', state: from, moved, folder });
    error = null;
    errorCode = null;
    const l = start();
    return l ? { ok: true, folder } : { ok: false, reason: error || 'start', code: errorCode };
  }
  /**
   * start(), and when the keys cannot be read: a start again, and the reset only with the person's consent (the panel
   * showed the reset confirm before Add device / Pair). → the link (or null), whether it was reset or came back.
   * @param {boolean} consent
   */
  function startForPairing(consent) {
    const l = start();
    if (l || !error || !RESETTABLE.has(error)) return { l, reset: false, recovered: false };
    const r = resetKeys({ retryOnly: !consent });
    return { l: link, reset: r.ok && !r.recovered, recovered: Boolean(r.recovered) };
  }
  const C_Link = require('./link.js').Link;

  const withTargets = (v) => ({ ...v, queuedHandoffs: d.handoff?.queued?.() || [], handoffs: { ...v.handoffs, in: v.handoffs.in.map((x) => ({ ...x, target: targetFor(x.id), answered: answered.has(x.id) })) } });
  function targetFor(id) {
    if (!defaults.has(id)) { const h = link?.handoffsIn.get(id); defaults.set(id, h ? H.defaultTarget(h.offer) || '' : ''); }
    return defaults.get(id);
  }
  const opStatus = new Map();            // v3.33 `${devicePub}/${projectId}` → { op, state: 'sent'|'ok'|'failed', reason?, at } (our asks)
  // phone push: each phone row says whether it has a relay registration and whether pushes are on for it
  const withPush = (v) => (d.push && Array.isArray(v.phones) ? { ...v, phones: v.phones.map((ph) => ({ ...ph, push: d.push.registered(ph.id) ? (d.push.enabled(ph.id) ? 'on' : 'off') : 'none' })) } : v);
  const view = () => ({ projOps: Object.fromEntries(opStatus), sessReaders: [...readers.values()].map((r) => ({ device: r.device, project: r.project })), ...(link ? { ...withPush(withTargets(link.view())), error: null, errorCode: null } : { name: os.hostname(), id: '', pairing: null, devices: [], remotes: [], outgoing: [], handoffs: { out: [], in: [] }, self: { app: '', res: null, catalog: [] }, error: error || 'off', errorCode, canReset: resettable(error), canRetry: Boolean(error && RESETTABLE.has(error)) }), owners: ownersView() });
  let pushTimer = null;
  function push() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => { pushTimer = null; d.send('link:changed', view()); }, 100);
  }

  function onRemote(device, snap, prev) {
    const was = new Map((prev?.projects || []).map((p) => [p.id, p.status]));
    for (const p of snap.projects) {
      if (p.status === 'approval' && was.get(p.id) !== 'approval') d.notify(d.T('main.linkApproval', { device: device.name, project: p.name }), p.tool ? d.T('main.notifyPermissionTool', { tool: p.tool }) : '');
    }
  }

  function log(device, project, text, outcome) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(logFile, `${JSON.stringify(C.logEntry(Date.now(), device, project, text, outcome))}\n`); } catch { /* the log is best effort */ }
  }

  // --- project handoff (v3.29)
  function hlog(entry) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(handoffLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`); } catch { /* best effort */ }
  }
  /** @returns {Record<string, { owner: string, ownerName: string, project: string, at: number, handoffId?: string, pub?: string, projectId?: string, wipPushed?: boolean, remoteName?: string, wip?: string }>} folder → who owns it ('self' or a device key) */
  const readOwners = () => { const o = readJson(ownersFile); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; };
  /** owner 'unknown': handed to the device ownerName, outcome not known yet (extra: handoffId, pub, projectId, push data). */
  function setOwner(folder, owner, ownerName, project, extra = {}) {
    const o = readOwners();
    if (owner == null) delete o[folder];
    else o[folder] = { owner, ownerName, project, at: Date.now(), ...extra };
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(ownersFile, JSON.stringify(o, null, 2), { mode: 0o600 }); } catch { /* best effort */ }
  }
  const ownersView = () => Object.entries(readOwners()).filter(([, v]) => v && v.owner && v.owner !== 'self').map(([folder, v]) => ({ dir: folder, project: String(v.project || ''), deviceName: String(v.ownerName || '?'), at: Number(v.at) || 0, unknown: v.owner === 'unknown', online: Boolean(v.pub && link?.conns.has(v.pub)) }));

  /** The receiver's result for a handoff this side had marked unknown (it applied, or not, while we were apart). */
  function onLateResult({ device, id, ok, applied, reason: _reason }) {
    const hit = Object.entries(readOwners()).find(([, v]) => v?.owner === 'unknown' && v.handoffId === id && v.pub === device.pub);
    if (!hit) return;
    const [folder, v] = hit;
    hlog({ dir: 'out', device: device.name, project: v.project, outcome: ok ? `late-done:${applied || ''}` : 'late-failed' });
    if (ok) {
      setOwner(folder, device.pub, device.name, v.project);
      if (v.wipPushed) H.deleteRemoteWip({ top: folder, remoteName: v.remoteName, wip: v.wip });
      if (v.projectId) d.handoff?.release(v.projectId);
    } else {
      setOwner(folder, null);
      if (v.projectId) d.handoff?.lock(v.projectId, false);
    }
    push();
  }

  /** The answer to "Ask again": applied / not-applied resolve it like a late result; unknown leaves it locked. */
  function onStatus({ device, id, status, applied, reason }) {
    if (status === 'applied' || status === 'not-applied') return onLateResult({ device, id, ok: status === 'applied', applied, reason });
    const hit = Object.values(readOwners()).find((v) => v?.owner === 'unknown' && v.handoffId === id && v.pub === device.pub);
    if (hit) { hlog({ dir: 'out', device: device.name, project: hit.project, outcome: 'query:unknown' }); d.notify(d.T('main.handoffStillUnknown', { project: hit.project, device: device.name }), ''); }
  }
  const unknownEntry = (folder) => { const v = readOwners()[folder]; return v?.owner === 'unknown' ? v : null; };
  /** The owners.json folder of a project whose handoff outcome is unknown, or null. */
  function unknownFor(projectId) {
    const hit = Object.entries(readOwners()).find(([, v]) => v?.owner === 'unknown' && v.projectId === projectId);
    return hit ? { dir: hit[0], project: String(hit[1].project || ''), deviceName: String(hit[1].ownerName || '?'), online: Boolean(link?.conns.has(hit[1].pub)) } : null;
  }
  /** "Ask again": re-queries the receiver (ho-query). Returns false when it is offline. */
  function askAgain(folder) {
    const v = unknownEntry(folder);
    if (!v || !link || !v.handoffId || !v.pub) return false;
    const ok = link.queryHandoff(v.pub, v.handoffId);
    hlog({ dir: 'out', device: v.ownerName, project: v.project, outcome: ok ? 'query' : 'query:offline' });
    return ok;
  }
  /** "Keep it here": after a warning that both machines may then own it, unlocks the project here and forgets the handoff. */
  async function keepHere(folder) {
    const v = unknownEntry(folder);
    if (!v || !d.handoff) return false;
    if (!(await d.handoff.confirmKeep(String(v.project || ''), String(v.ownerName || '?')))) return false;
    if (!unknownEntry(folder)) return false;   // resolved meanwhile
    setOwner(folder, null);
    if (v.projectId) d.handoff.lock(v.projectId, false);
    hlog({ dir: 'out', device: v.ownerName, project: v.project, outcome: 'kept-here', handoffId: v.handoffId });
    push();
    return true;
  }

  /** Hands a local project to a paired device. Resolves with the outcome; on success the project leaves this office. */
  /** @type {Map<string, symbol>} projectId -> the handoff job that holds its lock */
  const lockOwners = new Map();
  async function handOff(pub, projectId, /** @type {{ mcpPick?: string[] }} */ { mcpPick } = {}) {
    const l = start();
    const dev = l?.devices.find((x) => x.pub === pub);
    if (!l || !dev || !d.handoff) return { ok: false, reason: 'not-allowed' };
    const info = d.handoff.describe(projectId);
    if (!info) return { ok: false, reason: 'unknown-project' };
    const isGit = Boolean(H.gitInfo(info.dir));
    const why = H.refusal({ engine: info.engine, busy: info.busy, git: isGit, subfolder: isGit && !H.isRepoRoot(info.dir), online: l.conns.has(pub) });
    if (why) { hlog({ dir: 'out', device: dev.name, project: info.name, outcome: `refused:${why}` }); return { ok: false, reason: why }; }
    // no prompts (typed or remote) reach the project's tabs from the snapshot until the outcome is known
    // one project moves to one machine at a time: refused while any job of it runs (whatever the device) or its lock is held
    if (d.syncJobs?.runningForProject(projectId)) return { ok: false, reason: 'already-running' };
    if (info.locked) return { ok: false, reason: 'busy' };
    const jobKey = SJ.keyOf(pub, projectId);
    const started = d.syncJobs?.start(jobKey, { project: info.name, projectId, machine: dev.name, direction: 'out' });
    if (started?.existing) return { ok: false, reason: 'already-running' };
    const lockToken = Symbol('handoff');
    lockOwners.set(projectId, lockToken);
    d.handoff.lock(projectId, true);
    /** @type {any} */ let r;
    let ticker = null;
    const found = d.handoff.mcp?.(projectId) || { items: [], skipped: [] };
    const peerMcp = l.peerHas(pub, 'ho-mcp');
    const chosen = HM.pick(found.items, mcpPick);
    const { items, tooLarge } = HM.fit(peerMcp ? chosen : []);
    const servers = HM.payload(items);
    const left = found.items.filter((i) => !chosen.includes(i)).map((i) => i.name);
    const mcp = { names: items.map((i) => i.name), skipped: [...found.skipped, ...left, ...tooLarge.map((n) => `${n} (too large)`)] };
    if (!peerMcp && chosen.length) d.notify(d.T('main.handoffMcpOldPeer'), '');
    let snap = null;
    let pushed = false;
    const tmpFiles = [];
    // v3.230 a peer with 'ho2' gets the streamed, compressed, remote-delta form; an older one the legacy buffers (small projects only)
    const v2 = l.peerHas(pub, 'ho2');
    try {
      snap = H.snapshotWip(info.dir);
      if (!snap) r = { ok: false, reason: 'not-git' };
      else {
        const s = snap;
        // just before the data goes: still idle, and nothing changed in the folder since the snapshot
        const beforeSend = () => H.changedSince(s, info.dir) || (d.handoff?.describe(projectId)?.busy ? 'busy' : null);
        const meta = { root: info.root, dir: info.dir, sessionIds: info.sessionIds, memoryDir: info.memoryDir, factsFile: info.factsFile, settings: info.settings };
        // real progress from the wire: bytes sent of the pack and the bundle, and which of the two parts is going
        let lastId = '';
        const onStart = (h) => {
          lastId = h.id;
          d.syncJobs?.setCancel(jobKey, () => l.cancelHandoff(h.id));
          const tick = () => d.syncJobs?.progress(jobKey, { phase: h.stage, bytesDone: h.sent, bytesTotal: h.total, filesDone: h.partsDone, filesTotal: h.partsTotal, currentFile: h.part || '' });
          tick();
          ticker = setInterval(tick, 250);
        };
        if (v2) {
          // the first try uses the remote for what it already has; if the receiver cannot reach that remote, one more try sends everything over the link
          let prevId = '';
          for (let attempt = 0; attempt < 2; attempt++) {
            const code = await H.prepareCodeV2(snap, os.tmpdir(), { forceFull: attempt === 1 });
            if ('reason' in code) { r = { ok: false, reason: code.reason }; break; }
            tmpFiles.push(code.bundle.file);
            const packFile = path.join(os.tmpdir(), `agent-office-pack-${crypto.randomBytes(6).toString('hex')}.gz`);
            tmpFiles.push(packFile);
            await H.packSessionFile(meta, packFile);
            const pack = await HS.fileSource(packFile);
            hlog({ dir: 'out', device: dev.name, project: info.name, outcome: `offered:${code.mode}`, wip: snap.wip, bytes: pack.size + code.bundle.size, v: 2 });
            r = await l.offerHandoff(pub, { name: info.name, dir: info.dir, mcp, git: { mode: code.mode, wip: snap.wip, base: snap.base, root: snap.root, branch: snap.branch, remote: snap.remote } }, { mcp: servers, v2: true, pack, bundle: code.bundle }, { beforeSend, onStart, ...(attempt === 1 && prevId ? { retryOf: prevId } : {}) });
            prevId = lastId;
            if (ticker) { clearInterval(ticker); ticker = null; }
            if (r.ok || r.reason !== 'remote-fetch-failed' || code.mode !== 'delta') break;
            hlog({ dir: 'out', device: dev.name, project: info.name, outcome: 'retry:full-bundle' });
          }
        } else {
          const code = await H.prepareCode(snap, os.tmpdir(), { confirmPush: (url) => d.handoff.confirmPush(info.name, url) });
          if ('reason' in code) r = { ok: false, reason: code.reason === 'too-large' ? 'peer-outdated' : code.reason };   // too big for the old protocol: the other device needs the update
          else {
            pushed = code.mode === 'remote';
            const pack = H.packSession(meta);
            hlog({ dir: 'out', device: dev.name, project: info.name, outcome: `offered:${code.mode}`, wip: snap.wip, bytes: pack.length + (code.bundle?.length || 0) });
            r = await l.offerHandoff(pub, { name: info.name, dir: info.dir, mcp, git: { mode: code.mode, wip: snap.wip, base: snap.base, root: snap.root, branch: snap.branch, remote: snap.remote } }, { mcp: servers, pack, bundle: code.bundle }, { beforeSend, onStart });
          }
        }
      }
    } catch (e) { r = { ok: false, reason: String(e.message) === 'too-large' ? (v2 ? 'too-large' : 'peer-outdated') : 'bad-data' }; }
    for (const f of tmpFiles) fs.rmSync(f, { force: true });
    if (ticker) clearInterval(ticker);
    d.syncJobs?.finish(jobKey, { ok: Boolean(r.ok), unknown: Boolean(r.unknown), error: r.ok ? '' : String(r.reason || 'failed') });
    const ownsLock = lockOwners.get(projectId) === lockToken;   // only the job that took the lock may release it
    if (ownsLock && !r.unknown) lockOwners.delete(projectId);
    const ignored = H.ignoredFiles(info.dir);
    hlog({ dir: 'out', device: dev.name, project: info.name, ...(ignored.length ? { notSent: ignored.length } : {}), outcome: r.ok ? `done:${r.applied || ''}` : r.unknown ? `unknown:${r.reason}` : `failed:${r.reason}` });
    if (r.ok) {
      setOwner(info.dir, pub, dev.name, info.name);
      if (pushed && snap) H.deleteRemoteWip(snap);
      if (ownsLock) d.handoff.release(projectId);
    } else if (r.unknown) {
      // the receiver may have applied it: neither side runs it until its result comes (on the next connection)
      setOwner(info.dir, 'unknown', dev.name, info.name, { handoffId: r.id, pub, projectId, wipPushed: pushed, remoteName: snap?.remoteName || '', wip: snap?.wip || '' });
    } else {
      if (pushed && snap) H.deleteRemoteWip(snap);
      if (ownsLock) d.handoff.lock(projectId, false);
    }
    push();
    return r;
  }

  function onHandoffOffer({ device, offer }) {
    hlog({ dir: 'in', device: device.name, project: offer.name, outcome: 'offered', mode: offer.git.mode });
    d.notify(d.T('main.handoffOffer', { device: device.name, project: offer.name }), '');
    // a full-bundle retry of an offer this person already accepted (same device, project and path): same folder, no second question
    const prev = offer.retryOf ? accepted.get(offer.retryOf) : null;
    accepted.delete(offer.retryOf);
    if (prev && prev.pub === device.pub && prev.name === offer.name && prev.dir === offer.dir && link && !answered.has(offer.id)) {
      answered.add(offer.id);
      targets.set(offer.id, prev.folder);
      accepted.set(offer.id, prev);
      if (!link.answerHandoff(offer.id, true, undefined, { mcp: prev.mcpPick })) { targets.delete(offer.id); accepted.delete(offer.id); answered.delete(offer.id); }
    }
    push();
  }
  /** The person's answer: on accept the folder is the sender's path when free or the same repo, else picked. */
  async function answerHandoff(l, id, accept, mcpPick) {
    const h = l.handoffsIn.get(id);
    if (!h || h.stage !== 'asking' || answered.has(id)) return;
    answered.add(id);
    push();
    if (!accept) { hlog({ dir: 'in', project: h.offer.name, outcome: 'declined' }); l.answerHandoff(id, false); return; }
    // the sender's path is used only when it is free or the same repository; any other folder is the person's choice
    const folder = targetFor(id) || await d.handoff?.pickFolder(h.offer.dir);
    if (!folder || !path.isAbsolute(folder)) { l.answerHandoff(id, false, 'cancelled'); return; }
    // the offer ended while the folder picker was open (its device was paused or removed, it failed, the link stopped):
    // nothing is kept for it, so no folder waits for an offer that is gone
    if (l !== link || l.handoffsIn.get(id) !== h || h.stage !== 'asking') { targets.delete(id); defaults.delete(id); answered.delete(id); push(); return; }
    targets.set(id, folder);
    accepted.set(id, { pub: h.pub, name: h.offer.name, dir: h.offer.dir, folder, mcpPick });
    if (accepted.size > 20) accepted.delete(accepted.keys().next().value);
    if (!l.answerHandoff(id, true, undefined, { mcp: mcpPick })) { targets.delete(id); accepted.delete(id); }   // refused after all (paused meanwhile): the folder is not kept
  }
  async function applyHandoff({ device, offer, parts, done, alive = () => true }) {
    const folder = targets.get(offer.id);
    targets.delete(offer.id);
    defaults.delete(offer.id);
    answered.delete(offer.id);
    let bundleFile = null;
    try {
      // v3.230 v2 parts are files (a gzip record pack, a bundle); a v1 offer still arrives as buffers
      const pack = parts.v2 ? await H.inspectPackFile(parts.packFile) : H.parsePack(parts.pack);
      if (!folder || !pack || !d.handoff) return done({ ok: false, reason: 'bad-data' });
      if (parts.v2) bundleFile = parts.bundleFile;
      else if (parts.bundle) { bundleFile = path.join(os.tmpdir(), `agent-office-handoff-${offer.id}.bundle`); fs.writeFileSync(bundleFile, parts.bundle, { mode: 0o600 }); }
      await H.receiveCode(folder, offer.git, bundleFile);
      const applied = H.restoreWip(folder, offer.git);
      const target = d.handoff.target(folder);   // the account of the project at this folder if there is one
      // the sender gave up meanwhile (it then still owns the project): leave the fetched branch, adopt nothing
      if (!alive() || !link?.handoffsIn.has(offer.id)) {
        hlog({ dir: 'in', device: device.name, project: offer.name, outcome: 'failed:dropped', folder });
        return done({ ok: false, reason: 'cancelled' });
      }
      const wopts = { from: offer.dir, to: folder, root: target.root, memoryDir: target.memoryDir, factsFile: target.factsFile };
      if (parts.v2) await H.writeSessionFile(parts.packFile, wopts); else H.writeSession(pack, wopts);
      // MCP servers go into the target account's config before the sessions start; a failure never fails the handoff
      const received = link.handoffsIn.get(offer.id)?.mcp;
      if (received && Object.keys(received.servers).length) {
        try { d.handoff.writeMcp?.(folder, target.accountId, received.servers); }
        catch (e) {
          console.error('handoff mcp write failed:', e?.code || e?.name || 'unknown');   // never the message: it can quote the config
          d.notify(d.T('main.handoffMcpFailed', { project: offer.name }), '');
        }
      }
      d.handoff.adopt({ dir: folder, settings: pack.settings, sessionIds: pack.sessionIds, accountId: target.accountId });
      // office servers need the project to exist: registered after adopt, which restarts its sessions if needed
      if (received?.office.length) {
        try { d.handoff.addOffice?.(folder, received.office); }
        catch (e) {
          console.error('handoff mcp register failed:', e?.code || e?.name || 'unknown');
          d.notify(d.T('main.handoffMcpFailed', { project: offer.name }), '');
        }
      }
      setOwner(folder, 'self', '', offer.name);
      hlog({ dir: 'in', device: device.name, project: offer.name, outcome: `done:${applied}`, folder });
      if (applied === 'branch-only') d.notify(d.T('main.handoffBranchOnly', { project: offer.name, branch: offer.git.wip }), '');
      done({ ok: true, applied });
    } catch (e) {
      hlog({ dir: 'in', device: device.name, project: offer.name, outcome: 'failed:apply-failed', error: C.cleanLine(e.message, 200) });
      done({ ok: false, reason: String(e.message) === 'remote-fetch-failed' ? 'remote-fetch-failed' : e && (e.code === 'ENOSPC' || e.code === 'EDQUOT') ? (parts.v2 ? 'disk-full' : 'apply-failed') : 'apply-failed' });
    } finally {
      if (bundleFile && !parts.v2) fs.rmSync(bundleFile, { force: true });
      push();
    }
  }

  /** v3.97 Is this a device's entry for a project that answers or skips its permission prompts right now? */
  const unattendedFor = (device, project) => device.pub !== SELF && Boolean(d.answersPrompts?.(project));
  /** v3.97 that device may run unattended here (v3.101: paired and not paused), read at the moment of the check. */
  const ownDevice = (device) => Boolean(link) && C.mayRunUnattended(link.devices, link.secrets, device.pub);
  // Claude Code projects only: their busy state is known (pid file) and their prompt takes a bracketed paste.
  function onCommand({ device, id, project, text, reply, report = false, ttl = 0, revive = false, files = [] }) {
    // v3.83 a staff member's desk (a tab id `<project>:<n>`) is a target for this machine's own tasks only (HQ): paired
    // devices see projects, never desks (d.desk resolves it, or null)
    const p = d.projects().find((x) => x.id === project) || (device.pub === SELF ? d.desk?.(project) || null : null);
    const done = (status, reason) => { log(device.name, p?.name || project, text, `${report ? 'task:' : ''}${reason ? `${status}:${reason}` : status}`); reply(status, reason); };
    if (!p) return done('rejected', 'unknown-project');
    if (p.engine !== 'claude') return done('rejected', 'engine');
    if (report && d.loginOf?.(project) === 'out') return done('rejected', 'logged-out');   // v3.35
    // v3.71/v3.72: a tab that answers or skips its permission prompts never takes another device's text (v3.48: the
    // runner never answers a prompt for a device). This machine's own tasks (SELF: HQ, routines, a local boss) still run.
    // v3.97: a device the person marked as their own computer is taken; the project's own unattended mode then applies.
    const unattended = unattendedFor(device, project);
    if (unattended && !ownDevice(device)) return done('rejected', 'not-allowed');
    const q = queue.get(project) || [];
    if (q.length >= QUEUE_MAX) return done('rejected', 'queue-full');
    if (files.length) {
      const got = TF.deliver(text, files, d.handoff?.describe(project)?.dir || '', id);
      text = got.text;
      if (got.failed.length) log(device.name, p.name, got.failed.join(', '), 'task:files-failed');
    }
    // v3.99 another device's task keeps `revive` only as a task (report) from a device that may manage projects here (v3.101: paired, not paused)
    q.push({ id, device, text, at: Date.now(), reply, report, ttl, revive: Boolean(revive) && (device.pub === SELF || (report && mayRevive(device))) });
    queue.set(project, q);
    if (unattended) { log(device.name, p.name, text, `${report ? 'task:' : ''}queued:${UNATTENDED}`); reply('queued'); } else done('queued');
    pump();
  }
  /** v3.99 may this device's task start a stopped project here? This machine's own always; a paired device while it
   *  is not paused (v3.101), read fresh at every check. */
  const mayRevive = (device) => device.pub === SELF || (Boolean(link) && C.mayManage(link.devices, link.secrets, device.pub));
  /** v3.101 was that device paused meanwhile (its queued entries are refused at the pump)? */
  const pausedNow = (device) => Boolean(link) && C.isPaused(link.devices, device.pub);
  const reviveBudget = new Map();   // project -> { n tries, at last try, since first seen gone }
  const startingSince = new Map();  // project -> when the queue first saw its tab 'starting' (this spell)
  /** Hands one queued entry to the tab through `put(text, opts)` (typing, or main starting the tab with it as its first
   *  prompt) → true when it went in ('delivered' sent). Reports (v3.35): the plugin reports on the marked task
   *  (hooks/reports.ts); a device's expectation is saved BEFORE (a crash between the two never types it twice on resync). */
  function deliver(c, project, put) {
    if (c.report) {
      const remote = c.device.pub !== SELF;
      if (remote) link?.expectReport(c.id, c.device.pub, project);
      let ok; try { ok = put(C.markedTask(c.id, c.device.name, c.text), { taskId: c.id }) === true; } catch { ok = false; }
      if (!ok) { if (remote) link?.dropReport(c.id); return false; }
      if (!remote) { localTasks.add(c.id); saveTaskIds(localTasksFile, localTasks); localInto.set(c.id, { tab: project, at: Date.now() }); }
    } else if (put(C.markedCommand(c.device.name, c.text), {}) !== true) return false;
    // v3.97 it went into a tab that answers or skips its prompts (only a trusted device's entry gets this far): logged as such
    if (unattendedFor(c.device, project)) log(c.device.name, d.projects().find((x) => x.id === project)?.name || project, c.text, `${c.report ? 'task:' : ''}delivered:${UNATTENDED}`);
    c.reply('delivered');
    return true;
  }
  function pump() {
    const now = Date.now();
    for (const [project, q] of queue) {
      while (q.length) {
        const c = q[0];
        if (c.device.pub !== SELF && !link?.devices.some((x) => x.pub === c.device.pub)) { q.shift(); continue; }   // removed meanwhile
        if (now - c.at > ttlOf(c)) { q.shift(); c.reply('rejected', 'expired'); continue; }
        // v3.71/v3.72: the switch was turned on while a device's command waited here: refused now, never typed
        // v3.97: unless that device may run unattended now
        // v3.101: a device paused while its command or task waited here is refused the same way, whatever the project
        if (c.device.pub !== SELF && (pausedNow(c.device) || (unattendedFor(c.device, project) && !ownDevice(c.device)))) {
          q.shift();
          log(c.device.name, d.projects().find((x) => x.id === project)?.name || project, c.text, `${c.report ? 'task:' : ''}rejected:not-allowed`);
          c.reply('rejected', 'not-allowed');
          continue;
        }
        const s = d.tabState(project);
        if (s === 'gone') {
          // v3.46 amendment: a local HQ task wakes a sleeping or starts a stopped boss (manage 'start'), a few times at
          // most, and waits for it; everything else (and a start that failed) is refused 'not-running' as before
          // v3.99 another device's HQ task (cmd.revive) starts it too, only while that device may manage projects here
          // (checked at accept and again here: the switch may have gone off while the task waited), never within
          // STOPPED_HERE_MS of the person here stopping the project themselves; each start is logged and shown
          const far = c.device.pub !== SELF;
          if (far && c.revive && d.manage && mayRevive(c.device) && now - (d.stoppedHere?.(project) || 0) < STOPPED_HERE_MS) {
            q.shift();
            log(c.device.name, d.projects().find((x) => x.id === project)?.name || project, c.text, 'task:rejected:stopped-here');
            c.reply('rejected', 'stopped-here');
            continue;
          }
          // v3.126 the project's lock: a desk whose project has another tab at work is not started either (it waits)
          if (c.revive && c.device.pub === SELF && d.deskLock?.(project)) break;
          if (c.revive && d.manage && mayRevive(c.device)) {
            // one budget per project, not per queued entry; the first try is at once (asleep) or after a short settle (stopped), see v3.104
            let b = reviveBudget.get(project);
            if (b && now - Math.max(b.at, b.since) > REVIVE_STALE_MS) b = null;
            if (!b) { b = { n: 0, at: 0, since: now, seen: now }; reviveBudget.set(project, b); }
            // pumps only run while something is queued: a gap since the last gone-sighting means the tab was up (or nothing
            // waited) meanwhile, so this is a new gone spell: its minute starts now; n and at stay (the cap survives re-dispatch)
            else if (now - (b.seen ?? now) > REVIVE_SEEN_MS) b.since = now;
            b.seen = now;
            if (b.n >= REVIVE_MAX) {
              if (now - b.at < REVIVE_GAP_MS) break;   // give the last try its minute
              q.shift(); c.reply('rejected', 'not-running'); continue;
            }
            // a desk is gone on purpose (HQ opens it without starting it): no minute's wait for its first start
            const isDesk = !b.n && String(project).includes(':') && Boolean(d.desk?.(project));
            // v3.99 nor for another device's task: nothing here started the project before it arrived
            // v3.104 the first start is at once for a sleeping tab and, for a stopped one, after a short settle time (it may still
            // be shutting down); only the person's own recent stop here keeps the old minute. Retries keep the minute.
            const mine = !far && now - (d.stoppedHere?.(project) || 0) < STOPPED_HERE_MS;
            const gap = b.n ? REVIVE_GAP_MS : d.asleep?.(project) ? 0 : mine ? REVIVE_GAP_MS : REVIVE_SETTLE_MS;
            if (!isDesk && !(far && !b.n) && now - (b.n ? b.at : b.since) < gap) break;
            b.n += 1; b.at = now;
            // v3.99 manage.log and the notice are written after the start ran, with its real outcome
            const startNote = (reason) => {
              if (!far) return;
              const name = d.projects().find((x) => x.id === project)?.name || project;
              mlog({ device: c.device.name, op: 'start', project: name, outcome: reason ? `failed:${reason}` : 'ok', via: 'task', task: c.id });
              try { d.notify(d.T('main.projOpNotice', { device: c.device.name, project: name, op: reason ? `${d.T('machines.op.start')} (${reason})` : d.T('machines.op.start') }), ''); } catch { /* the notice is best effort */ }
            };
            // v3.83 amendment: started with the task as its first prompt (a fresh session takes no typing, see 'starting')
            if (d.startWith) {
              let ok; try { ok = deliver(c, project, (text) => d.startWith(project, text)); } catch { ok = false; }
              // v3.99 a device's budget is given back only when the tab is seen ready (below): it cannot loop starts
              if (ok) { startNote(); q.shift(); if (!far) reviveBudget.delete(project); break; }
            }
            let r; try { r = d.manage('start', project); } catch { r = { ok: false }; }
            if (r && typeof r.then !== 'function' && r.ok === false) { startNote(String(r.reason || 'failed')); q.shift(); c.reply('rejected', r.reason === 'locked' ? 'locked' : 'not-running'); continue; }
            startNote();
            break;
          }
          q.shift(); c.reply('rejected', 'not-running'); continue;
        }
        if (s === 'ready') { reviveBudget.delete(project); startingSince.delete(project); }
        if (s !== 'starting') startingSince.delete(project);
        // v3.83 amendment: a tab of this machine's own that stays 'starting' (a fresh session never takes typed text
        // before its first prompt) is restarted by main with the HQ task as that first prompt; main refuses when the
        // tab had a prompt, the person is typing in it, or it was already started that way (then it keeps waiting)
        // v3.99 never for another device's task: a tab the person here just opened is not restarted for it
        if (s === 'starting' && c.revive && c.device.pub === SELF && d.startWith) {
          if (!startingSince.has(project)) startingSince.set(project, now);
          if (startingAction({ since: startingSince.get(project), now, hqDesk: Boolean(d.hqDesk?.(project)), locked: Boolean(d.deskLock?.(project)) }) === 'restart') {
            let ok; try { ok = deliver(c, project, (text) => d.startWith(project, text)); } catch { ok = false; }
            startingSince.delete(project);
            if (ok) { q.shift(); break; }
          }
        }
        // 'busy' and 'starting' (no session id or no first prompt yet: the trust dialog may be up, v3.31) wait
        if (s !== 'ready') break;
        q.shift();
        // type() → false: not typed (the project got handoff-locked meanwhile): refused, never 'delivered'
        if (!deliver(c, project, (text, opts) => d.type(project, text, opts) !== false)) c.reply('rejected', c.report ? 'locked' : 'not-running');   // v1-safe reason
        break;                                     // one per project per tick: the tab is busy after a prompt
      }
      if (!q.length) queue.delete(project);
    }
    taskStatuses();
  }
  /** v3.48 the live status of every task a device sent here (cap task-status): queued + why (like the local cards), then
   *  delivered / running / needs-approval from the boss tab. Never answers a permission prompt: it only reports it. */
  function taskStatuses() {
    const l = link;
    if (!l) return;
    const now = Date.now();
    for (const [project, q] of queue) {
      const ts = d.tabState(project);
      const state = ts === 'gone' ? (d.asleep?.(project) ? 'asleep' : 'not-running') : ts;
      q.forEach((c, i) => { if (c.report && c.device.pub !== SELF) l.taskState(c.id, 'queued', { state, pos: i + 1, len: q.length, expiresIn: Math.max(0, Math.min(C.TASK_TTL_MAX, c.at + ttlOf(c) - now)) }); });
    }
    const last = new Map();   // the newest typed task per project is the one its boss works on
    for (const t of l.typedTasks()) last.set(t.project, t.id);
    for (const t of l.typedTasks()) {
      const ts = d.tabState(t.project);
      const st = last.get(t.project) !== t.id ? 'delivered' : d.attentionOf?.(t.project) === 'permission' ? 'needs-approval' : ts === 'busy' ? 'running' : 'delivered';
      l.taskState(t.id, st);
    }
  }
  /** v3.48 a device cancels its own task: removed while still queued here ('rejected: cancelled'); else its status is the answer. */
  function onTaskCancel({ device, id, answer }) {
    for (const [project, q] of queue) {
      const i = q.findIndex((c) => c.id === id && c.device.pub === device.pub);
      if (i < 0) continue;
      const [c] = q.splice(i, 1);
      if (!q.length) queue.delete(project);
      log(device.name, d.projects().find((x) => x.id === project)?.name || project, c.text, 'task:rejected:cancelled');
      c.reply('rejected', 'cancelled');
      return;
    }
    answer();
  }
  // --- v3.100 a paired device reads the session of one of our projects (contract v3.100). Only the project's main tab,
  // only chat items (src/chat.js linkItems: redacted text, tool names), only while that device is paired and not paused (v3.101).
  const SESS_POLL_MS = 1000;
  function clog(entry) { log({ name: entry.device }, 'hq', entry.firstLine, 'controller'); }
  function slog(entry) {
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.appendFileSync(sessLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 }); } catch { /* best effort */ }
  }
  /** main's answer for a project id: { file } (its main tab's transcript) or { reason }. */
  function sessionOf(project, sid, controller = false) {
    // v3.121 'hq' is opened only by a controller (onSessOpen): HQ's own transcript, read-only like any other
    if (project === 'hq') { try { return (d.hqSessionOf && d.hqSessionOf()) || { reason: 'unknown-project' }; } catch { return { reason: 'no-session' }; } }
    try { return (d.sessionOf && d.sessionOf(project, sid, controller)) || { reason: 'unknown-project' }; } catch { return { reason: 'no-session' }; }
  }
  /** cap 'sess-agent': a worker's own transcript = <session file without .jsonl>/subagents/agent-<id>.jsonl, built only
   *  from this project's session file and a validated id (CHAT.agentFile); a missing file falls back to the parent session. */
  function sessionWithAgent(project, sid, controller, agent) {
    const s = sessionOf(project, sid, controller);
    if (!agent || !s.file) return s;
    const f = CHAT.agentFile(s.file, agent);
    if (!f || !/^[a-z0-9]+$/.test(agent)) return s;
    try { if (fs.statSync(f).isFile()) return { ...s, file: f, agent: true }; } catch { /* missing: the parent session */ }
    return s;
  }
  const SESS_NOTIFY_MS = 10 * 60 * 1000;
  const notified = new Map();   // device pub/project → when it was last announced
  function onSessOpen({ key, device, project, sid, agent, refuse, controller = false }) {
    if (project === 'hq' && !controller) return refuse('unknown-project');
    const teamId = controller && d.teamOn?.() ? require('./team-wire.js').memberOfProjectId(project) : '';   // cap 'team': a member chat `team:<staffId>` (the link already checked the cap)
    const p = teamId ? (d.teamMember?.(teamId) || null) : controller && project === 'hq' ? { id: 'hq', name: 'HQ', engine: 'claude' } : d.projects().find((x) => x.id === project);   // v3.178 a controller with ctl2 may open any project
    if (!p) return refuse('unknown-project');
    if (p.engine !== 'claude') return refuse('engine');
    const s = sessionWithAgent(project, sid, controller, agent);
    if (!s.file) return refuse(C.SESS_REASONS.includes(s.reason) ? s.reason : 'no-session');
    const r = { key, device: device.name, project, sid, agent, controller, name: p.name, file: '', cursor: null };
    readers.set(key, r);
    slog({ device: device.name, project: p.name, event: 'open' });
    const nk = `${device.pub}/${project}`;
    if (Date.now() - (notified.get(nk) || 0) >= SESS_NOTIFY_MS) {   // every open is logged; the notice at most once per device and project per 10 minutes
      notified.set(nk, Date.now());
      d.notify(d.T('main.sessionViewed', { device: device.name, project: p.name }), '');
    }
    feed(r);
    if (!sessTimer) { sessTimer = setInterval(() => { for (const x of [...readers.values()]) feed(x); }, SESS_POLL_MS); sessTimer.unref?.(); }
    push();
  }
  /** Reads what the transcript gained and hands it to the link (the first read and a new session file start over). */
  function feed(r) {
    if (!readers.has(r.key)) return;
    const s = sessionWithAgent(r.project, r.sid, r.controller, r.agent);
    if (!s.file && r.sid && s.reason === 'unknown-session') { link?.endSess(r.key, 'unknown-session', 'closed'); return; }   // the requested session is gone (its tab closed): the read ends
    if (!s.file) return;   // no session right now: what was sent stays, the next one starts over
    if (s.file !== r.file) { r.file = s.file; r.cursor = null; }
    let items = [];
    let reset = false;
    for (let n = 0; n < 8; n++) {
      const x = CHAT.readChat(r.file, r.cursor, undefined, s.agent ? { sidechain: true } : {});
      if (x.reset) { reset = true; items = []; }
      r.cursor = x.cursor;
      items.push(...x.items);
      if (!x.more) break;
    }
    if (!reset && !items.length) return;
    const out = CHAT.linkItems(items);
    link?.sessPush(r.key, reset ? C.sessBackfill(out) : out, { reset, ...(r.agent && !s.agent ? { agent: false } : {}) });   // a requested worker transcript that is missing: the parent session, told to the phone
  }
  /** v3.207 One page of older messages for an open read: the first request (no head) returns what the phone's backfill left
   *  out of the loaded window, later ones page back from `head` (src/chat.js linkOlder). Never reads outside the session file. */
  function onSessOlder({ key, head, before, reply }) {
    const r = readers.get(key);
    if (!r) return reply({ reason: 'unknown-session' });
    const s = sessionWithAgent(r.project, r.sid, r.controller, r.agent);
    if (!s.file) return reply({ reason: C.SESS_REASONS.includes(s.reason) ? s.reason : 'no-session' });
    try { reply(CHAT.linkOlder(s.file, { head, before }, undefined, s.agent ? { sidechain: true } : {})); } catch { reply({ reason: 'no-session' }); }
  }
  function onSessClosed({ key, why }) {
    const r = readers.get(key);
    if (!r) return;   // refused before it started: nothing was sent, nothing is logged
    readers.delete(key);
    slog({ device: r.device, project: r.name, event: 'close', why });
    if (!readers.size && sessTimer) { clearInterval(sessTimer); sessTimer = null; }
    push();
  }

  // --- v3.33 project actions from a device allowed to manage (proj-op): one at a time, logged, a notice here
  const opQueue = [];
  let opRunning = false;
  function mlog(entry) {
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.appendFileSync(manageLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 }); } catch { /* best effort */ }
  }
  function onProjOp({ device, id, op, project, reply }) {
    if (opQueue.length >= QUEUE_MAX * 4) { mlog({ device: device.name, op, project, outcome: 'rejected:rate-limited' }); return reply(false, 'rate-limited'); }
    opQueue.push({ device, id, op, project, reply });
    runOps();
  }
  async function runOps() {
    if (opRunning) return;
    opRunning = true;
    try {
      while (opQueue.length) {
        const o = opQueue.shift();
        const p = d.projects().find((x) => x.id === o.project);
        const name = p?.name || o.project;
        // removed meanwhile: dropped, never run, no answer
        if (!link?.devices.some((x) => x.pub === o.device.pub)) { mlog({ device: o.device.name, op: o.op, project: name, outcome: 'dropped:removed' }); continue; }
        /** @type {{ ok: boolean, reason?: string }} */ let r;
        if (!p) r = { ok: false, reason: 'unknown-project' };
        else if (!d.manage) r = { ok: false, reason: 'failed' };
        else {
          try { r = await d.manage(o.op, p.id); } catch { r = { ok: false, reason: 'failed' }; }
          if (!r || typeof r.ok !== 'boolean') r = { ok: false, reason: 'failed' };
        }
        const reason = r.ok ? undefined : (C.PROJ_OP_REASONS.includes(r.reason) ? r.reason : 'failed');
        mlog({ device: o.device.name, op: o.op, project: name, outcome: r.ok ? 'ok' : `rejected:${reason}` });
        if (r.ok) d.notify(d.T('main.projOpNotice', { device: o.device.name, project: name, op: d.T(`machines.op.${o.op}`) }), '');
        o.reply(r.ok, reason);
      }
    } finally { opRunning = false; }
  }
  /** Asks a paired device to start / wake / sleep / stop one of its projects; the outcome shows in the view. */
  async function projOp(pub, projectId, op) {
    const l = link;
    if (!l) return { ok: false, reason: 'offline' };
    const key = `${pub}/${projectId}`;
    opStatus.set(key, { op, state: 'sent', at: Date.now() });
    push();
    const r = await l.sendProjOp(pub, projectId, op);
    if (l.devices.some((x) => x.pub === pub)) opStatus.set(key, { op, state: r.ok ? 'ok' : 'failed', ...(r.reason ? { reason: r.reason } : {}), at: Date.now() });
    else opStatus.delete(key);
    push();
    return r;
  }

  const pumpTimer = setInterval(() => { pump(); link?.pumpOutbox(); }, PUMP_MS);   // v3.48 the offline outbox too
  pumpTimer.unref?.();

  // --- v3.35 one boss: dispatch (office_dispatch) and the reports of dispatched tasks
  const localTasksFile = path.join(dir, 'local-tasks.json');
  const localTasks = loadTaskIds(localTasksFile);   // ids of tasks dispatched to a project of this machine (until reported; v3.46 kept across restarts)
  // v3.110 the tab each local task went into (this run only; main's dispatch records keep theirs across restarts)
  const localInto = new Map();   // task id -> { tab, at }
  const newId = () => require('crypto').randomBytes(8).toString('hex');
  /** A task for a project of this machine: the same queue and checks as a remote one. → { id, status, reason? } */
  /** onStatus(id, status, reason?) hears every status (queued, then delivered or rejected), also the later ones. */
  function dispatchLocal(projectId, text, fromName, onStatus, { ttl = 0, revive = false } = {}) {
    const s = C.sanitizeCommand(text);
    const id = newId();
    if (!s.ok) return { id, status: 'rejected', reason: s.reason };
    /** @type {any} */ let out = null;   // the latest answer so far ('delivered' may follow 'queued' at once)
    onCommand({ device: { pub: SELF, name: fromName }, id, project: projectId, text: s.text, report: true, ttl, revive, reply: (status, reason) => {
      out = { id, status, ...(reason ? { reason } : {}) };
      try { onStatus?.(id, status, reason); } catch { /* the caller's record */ }
    } });
    return out || { id, status: 'queued' };
  }
  /** A task for a project of a paired device (cmd with report, cap 'report'). Offline: refused, nothing queued. */
  /** v3.48 o.hold: an offline device's task waits in the outbox (sent on its next hello); o.ttl: its queue wait there (cap task-status). */
  function dispatchRemote(pub, projectId, text, { hold = false, ttl = 0, projectName = '', revive = false, filesFrom = null } = {}) {
    const l = link;
    if (!l || !C.offices(l.devices).some((x) => x.pub === pub)) return { id: '', status: 'rejected', reason: 'unknown-machine' };   // v3.121 never a phone
    const rec = l.sendCommand(pub, projectId, text, { report: true, hold, ttl, projectName, revive, filesFrom });   // v3.99 revive: HQ tasks only (main)
    return { id: rec.id, status: rec.status, ...(rec.reason ? { reason: rec.reason } : {}), ...(rec.files ? { files: rec.files } : {}), ...(rec.notSent?.length ? { notSent: rec.notSent } : {}) };
  }
  /** The reports the plugin wrote (<data dir>/reports/<id>.json): sent to the dispatcher, or handed to main. */
  function scanReports() {
    const rdir = d.reportsDir;
    if (!rdir) return;
    let names = [];
    try { names = fs.readdirSync(rdir).filter((n) => /^[A-Za-z0-9_.:-]{1,64}\.json$/.test(n)); } catch { return; }
    for (const n of names) {
      const f = path.join(rdir, n);
      const id = n.slice(0, -5);
      const report = readJson(f);
      let used = false;
      if (report) localInto.delete(id);
      if (report && localTasks.has(id)) { localTasks.delete(id); saveTaskIds(localTasksFile, localTasks); d.onReport?.({ id, machine: '', pub: SELF, report: C.cleanReport(report, true) }); used = true; }
      else if (report && link?.owesReport(id)) used = link.sendReport(id, report);
      let old = false;
      try { old = Date.now() - fs.statSync(f).mtimeMs > 24 * 3600 * 1000; } catch { /* gone */ }
      if (used || old || !report) fs.rmSync(f, { force: true });
    }
  }
  // v3.126 a report is taken as soon as the plugin writes it (fs.watch on the reports dir, debounced); the poll stays
  // as the fallback (a dir made later, a watch that errored or missed an event), and retries the watch each round
  let reportWatch = null;
  let reportKick = null;
  function watchReports() {
    const rdir = d.reportsDir;
    if (reportWatch || !rdir) return;
    try {
      reportWatch = fs.watch(rdir, () => {
        if (reportKick) return;
        reportKick = setTimeout(() => { reportKick = null; scanReports(); }, REPORT_DEBOUNCE_MS);
        reportKick.unref?.();
      });
      reportWatch.on('error', () => { try { reportWatch?.close(); } catch { /* gone */ } reportWatch = null; });
      reportWatch.unref?.();
    } catch { reportWatch = null; }   // no dir yet: the poll tries again
  }
  watchReports();
  const reportTimer = setInterval(() => { watchReports(); scanReports(); }, REPORT_POLL_MS);
  reportTimer.unref?.();

  /** Windows: a pairing or a permission turned on means P2P is really used: let main make sure the firewall rule exists (never blocks). */
  const wantP2pRule = () => { try { Promise.resolve(d.ensureFirewall?.()).catch(() => {}); } catch { /* silent */ } };
  let rdPair = null;   // v3.212 "Allow remote control from this machine" ticked in the pairing form (default unchecked)
  const ipc = (ch, fn) => d.ipcMain.handle(ch, async (_e, ...a) => { const l = start(); if (!l) return view(); await fn(l, ...a); return view(); });
  d.ipcMain.handle('link:get', () => { start(); return view(); });
  // v3.106 Add device and Pair while the keys cannot be read start again first, and reset only with { reset: true }
  // (the panel asked the reset confirm); resetDone / recovered tell the panel which happened
  const pairExtra = (reset, recovered) => ({ ...(reset ? { resetDone: true } : {}), ...(recovered ? { recovered: true } : {}) });
  d.ipcMain.handle('link:invite', async (_e, o) => {
    const { l, reset, recovered } = startForPairing(o?.reset === true);
    if (l) await l.invite();
    return { ...view(), ...pairExtra(reset, recovered) };
  });
  // v3.121 + Add phone: a one-time code for a phone controller, shown as a QR in the renderer
  // The panel must always get an answer: any failure comes back as `phoneError` (and is logged), never a silent no-op.
  d.ipcMain.handle('link:invitePhone', async () => {
    try {
      const { l } = startForPairing(false);
      if (!l) { rlog({ event: 'phone-invite-failed', state: error || 'off' }); return { ...view(), phoneError: error || 'off' }; }
      await l.invite({ kind: 'controller' });
      const v = view();
      if (!(v.pairing && v.pairing.kind === 'controller' && v.pairing.code)) { rlog({ event: 'phone-invite-failed', state: 'nocode' }); return { ...v, phoneError: 'nocode' }; }
      return v;
    } catch (e) {
      const message = C.cleanLine(String(/** @type {any} */ (e)?.message || e), 200);
      console.error('link: add phone failed:', e);
      rlog({ event: 'phone-invite-failed', state: 'throw', code: /** @type {any} */ (e)?.code || null, message });
      return { ...view(), phoneError: 'failed', phoneErrorDetail: message };
    }
  });
  d.ipcMain.handle('link:join', async (_e, code, o) => {
    const { l, reset, recovered } = startForPairing(o?.reset === true);
    const extra = pairExtra(reset, recovered);
    if (!l) return { ok: false, error: error || 'off', view: view(), ...extra };
    try { await l.join(code); return { ok: true, view: view(), ...extra }; } catch (e) { return { ok: false, error: String(e.message || e), view: view(), ...extra }; }
  });
  // v3.106 the Reset button (and Try again with { retryOnly: true }): refused (reason 'not-needed') unless the link is
  // off because its keys cannot be read; starts again first and resets only when the same resettable state comes back
  d.ipcMain.handle('link:reset', (_e, o) => { start(); const r = resetKeys({ retryOnly: o?.retryOnly === true }); return { ...r, view: view() }; });
  ipc('link:cancel', (l) => l.cancelPairing());
  ipc('link:setName', (l, name) => l.setName(String(name || '')));
  ipc('link:rename', (l, id, name) => l.rename(String(id), String(name || '')));
  // v3.101 the one control per device: paused = nothing is accepted from it. Only this machine's own Devices UI reaches
  // it; Link.persist then writes devices.json and the sealed set. What it still had queued here is refused at once.
  ipc('link:setPaused', (l, id, on) => { l.setOwn(String(id), on !== true); });
  ipc('link:remove', async (l, id) => { for (const k of [...opStatus.keys()]) if (k.startsWith(`${id}/`)) opStatus.delete(k); const r = await l.remove(String(id)); try { d.onForget?.(String(id)); } catch { /* the group cleanup never blocks a forget */ } return r; });
  ipc('link:projOp', (_l, id, project, op) => { projOp(String(id), String(project), String(op)); });   // v3.33: the outcome comes in a later view
  ipc('link:setShareClipboard', (l, id, on) => l.setShareClipboard(String(id), on === true));   // v3.212 host clipboard switch for one device (default ON)
  ipc('link:setAllowRemoteDesktop', (l, id, on) => { if (on === true) wantP2pRule(); l.setAllowRemoteDesktop(String(id), on === true); });   // v3.212 sealed switch, default OFF
  ipc('link:setRdOnPair', (_l, on) => { rdPair?.set(on === true); });
  ipc('link:setAllowHandoff', (l, id, on) => { if (on === true) wantP2pRule(); l.setAllowHandoff(String(id), on === true); });
  ipc('link:setPush', (_l, id, on) => { d.push?.setEnabled(String(id), on === true); });   // phone push: per-phone toggle
  ipc('link:setAllowAccounts', (l, id, on) => { if (on === true) wantP2pRule(); l.setAllowAccounts(String(id), on === true); });   // v3.31
  // v3.100 reading a session on another machine: the items come as 'link:sess' events
  d.ipcMain.handle('link:sessOpen', (_e, id, project, sid) => { const l = start(); return l ? l.openSess(String(id), String(project), sid ? String(sid) : undefined) : { ok: false, reason: 'offline' }; });
  d.ipcMain.handle('link:sessKeep', (_e, id) => { link?.keepSess(String(id)); });
  d.ipcMain.handle('link:sessClose', (_e, id) => { link?.closeSess(String(id)); });
  ipc('link:handoffAnswer', (l, id, accept, names) => answerHandoff(l, String(id), accept === true, Array.isArray(names) ? names.map(String) : undefined));
  ipc('link:handoffUnqueue', (_l, projectId) => d.handoff?.unqueue?.(String(projectId)));
  ipc('link:handoffAsk', (_l, folder) => askAgain(String(folder)));
  ipc('link:handoffKeep', (_l, folder) => keepHere(String(folder)));
  ipc('link:send', (l, id, project, text) => l.sendCommand(String(id), String(project), String(text ?? '')));
  // v3.34 login relay (asking side): start, open the sign-in page here, send the pasted code, cancel
  d.ipcMain.handle('link:loginStart', (_e, id, account) => { const l = start(); return l ? l.startRemoteLogin(String(id), String(account)) : { ok: false, reason: 'offline' }; });
  d.ipcMain.handle('link:loginCode', (_e, id, code) => { const l = start(); return l ? l.sendLoginCode(String(id), String(code ?? '')) : { ok: false, reason: 'offline' }; });
  ipc('link:loginCancel', (l, id) => l.cancelRemoteLogin(String(id)));
  d.ipcMain.handle('link:loginOpen', (_e, id) => {
    const url = start()?.loginUrl(String(id));
    if (!url || !C.loginUrlOk(url)) return false;   // checked again right before it is opened
    d.openExternal?.(url);
    return true;
  });

  // Start at launch only when something is paired: a user who never pairs never touches the DHT.
  if (fs.existsSync(devicesFile)) start();

  return {
    publish(projects, office, attention, groupColors) { if (link) link.publish(C.snapshotOf(projects, office, attention, groupColors)); },
    /** v3.32: this machine's resources (C.resOf) and project catalog; the link sends them by capability and opt-in. */
    publishMachine(res, catalog, accounts) { if (link) { link.publishRes(res); link.publishCatalog(catalog); if (accounts) link.publishAccounts(accounts); } },
    pump, dispatchLocal, dispatchRemote, scanReports, projOp,
    /** v3.46 a local task still waiting in a queue or for its report (startup: the HQ board marks the others lost). */
    remoteTaskOpen: (project) => remoteTaskOpen(queue, link, project),
    /** v3.46 amendment: where a local task waits → { project, pos (1-based), len, expiresAt } or null (not queued). */
    waitInfo(id) {
      for (const [project, q] of queue) {
        const i = q.findIndex((c) => c.id === id);
        if (i >= 0) return { project, pos: i + 1, len: q.length, expiresAt: q[i].at + ttlOf(q[i]) };
      }
      return null;
    },
    /** v3.46 amendment: removes a task of this machine from its queue; it is answered 'rejected: cancelled'. → true when found. */
    cancel(id) {
      for (const [project, q] of queue) {
        const i = q.findIndex((c) => c.id === id && c.device.pub === SELF);
        if (i < 0) continue;
        const [c] = q.splice(i, 1);
        if (!q.length) queue.delete(project);
        log(c.device.name, d.projects().find((x) => x.id === project)?.name || project, c.text, `${c.report ? 'task:' : ''}rejected:cancelled`);
        c.reply('rejected', 'cancelled');
        return true;
      }
      return false;
    },
    /** v3.48 a task sent to a device: its record (status, why it waits) or null; cancel of a held or queued one. */
    remoteTask: (id) => link?.sentTask(id) || null,
    cancelRemote: (id) => (link ? link.cancelTask(id) : { ok: false, reason: 'offline' }),
    pumpOutbox: () => link?.pumpOutbox(),
    /** v3.110 a task for this tab (another device's, or this machine's: HQ, a routine, a local boss) is queued, or went
     *  in and has not reported yet: the tab must not restart (a mode switch), or the task is lost. */
    taskOpenIn: (tab) => taskOpenIn(queue, link, localInto, String(tab), Date.now()),
    knows: (id) => localTasks.has(id) || [...queue.values()].some((q) => q.some((c) => c.id === id)),
    /** The Link (tests; null while off). */
    link: () => link,
    /** Paired offices a project can be handed to (online ones first); v3.121 never a phone. */
    devices() { const l = start(); return l ? C.offices(l.devices).map((x) => ({ id: x.pub, name: x.name, online: l.conns.has(x.pub) })) : []; },
    handOff, refresh: () => push(), peerHas: (pub, cap) => Boolean(link?.peerHas(pub, cap)), unknownFor, askAgain, keepHere,
    destroy() { clearInterval(pumpTimer); clearInterval(reportTimer); clearTimeout(reportKick); try { reportWatch?.close(); } catch { /* gone */ } reportWatch = null; clearInterval(sessTimer); relay?.destroy(); return link?.destroy(); },
  };
}

/** v3.46 depth 1 across machines: a paired device's task (report) for this project is queued or its report is owed. */
const remoteTaskOpen = (queue, link, project) => (queue.get(project) || []).some((c) => c.report && c.device.pub !== SELF) || Boolean(link?.owesReportFor?.(project));

/** v3.110 any task (any device, this one too) queued for this tab, owed a report from it, or typed into it here and not
 *  reported. A local task that never reports stops counting after LOCAL_OPEN_MS (the remote one after link's OWED_MS). */
const LOCAL_OPEN_MS = 4.5 * 3600 * 1000;
function taskOpenIn(queue, link, localInto, tab, now) {
  if ((queue.get(tab) || []).some((c) => c.report)) return true;
  if (link?.owesReportFor?.(tab)) return true;
  for (const [id, x] of localInto) {
    if (now - x.at >= LOCAL_OPEN_MS) localInto.delete(id);
    else if (x.tab === tab) return true;
  }
  return false;
}

module.exports = { setupLink, startingAction, STARTING_MS, loadTaskIds, saveTaskIds, ttlOf, remoteTaskOpen, taskOpenIn, LOCAL_OPEN_MS, QUEUE_TTL_MS };
