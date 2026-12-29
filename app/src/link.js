// Device link (contract v3.28, v3.31/v3.32 capabilities and machine data): Hyperswarm networking between this user's Agent Offices. No Electron: main.js
// gives it the key pair, the trust list and callbacks; tests run two of these on a local DHT testnet.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const { renameRetry } = require('./sealed.js');
const path = require('path');
const os = require('os');
const HS = require('./handoff-stream.js');
const { EventEmitter } = require('events');
const C = require('./link-core.js');
const TF = require('./task-files.js');
const W = require('./link-wire.js');
const TW = require('./team-wire.js');

const OWED_MS = 4 * 3600 * 1000 + 30 * 60 * 1000;
// v3.48 dispatcher task records: an offline device's task waits in the outbox this long (then 'expired')
const OUTBOX_TTL_MS = 24 * 3600 * 1000;
const DEV_OUT_TTL_MS = 3 * 60 * 1000;   // a late answer for an offline phone is kept this long
const DEV_OUT_MAX = 12;
const TASK_REC = ['held', 'sent', 'queued', 'delivered', 'running', 'needs-approval', 'unknown', 'reported', 'rejected', 'expired', 'lost'];
const TASK_DONE = new Set(['reported', 'rejected', 'expired', 'lost']);
const SEEN_OPEN = ['queued', 'delivered', 'running', 'needs-approval'];   // tasks-seen entries never evicted while young
const SEEN_PER_DEVICE = 200;

class Link extends EventEmitter {
  /**
   * @param {{ keyPair: { publicKey: Buffer, secretKey: Buffer }, name: string, confirmPair?: (name: string) => boolean | Promise<boolean>, devices?: C.Device[], secrets?: Record<string, string>,
   *   bootstrap?: any[], now?: () => number, swarmFactory?: (opts: any) => any, heartbeatMs?: number,
   *   handoffAskMs?: number, handoffAckMs?: number, handoffIdleMs?: number, resultsFile?: string | null, reportsFile?: string | null, tasksFile?: string | null, seenFile?: string | null, outboxTtlMs?: number, app?: string, sessGapMs?: number, projOpMs?: number, loginTimeoutMs?: number, log?: (...a: any[]) => void, teamOn?: () => boolean, platform?: string, meetings?: any }} o
   */
  constructor(o) {
    super();
    this.keyPair = o.keyPair;
    this.pub = C.hex(o.keyPair.publicKey);
    this.name = C.deviceName(o.name);
    // normalizeDevices resets the sealed-only switches to their defaults; the caller (link-host) passes devices that went through C.sealOwn, so carry those two over
    const given = /** @type {Map<any, any>} */ (new Map((Array.isArray(o.devices) ? o.devices : []).map((d) => [d?.pub, d])));
    this.devices = C.normalizeDevices(o.devices).map((d) => { const g = given.get(d.pub); return d.kind === 'controller' || !g ? d : /** @type {any} */ ({ ...d, allowRemoteDesktop: d.own && g.allowRemoteDesktop === true, shareClipboard: g.shareClipboard !== false }); });
    this.secrets = { ...(o.secrets || {}) };
    this.bootstrap = o.bootstrap;
    this.now = o.now || Date.now;
    this.platform = o.platform || process.platform;   // cap 'meetings' is advertised on darwin only
    this.meetings = null;                              // v3.216 Meetings dep (see the MeetingsDep typedef); set by the constructor option or setMeetings
    this.meetUnsub = null;
    this.teamOn = typeof o.teamOn === 'function' ? o.teamOn : () => false;   // cap 'team' is advertised and served only while this is true
    this.heartbeatMs = o.heartbeatMs || C.HEARTBEAT_MS;
    this.swarmFactory = o.swarmFactory || ((opts) => new (require('hyperswarm'))(opts));
    this.swarm = null;
    /** @type {Map<string, any>} remote desktop sessions by id */
    this.rdSessions = new Map();
    this.conns = new Map();      // device pub → conn (trusted sessions)
    this.remotes = new Map();    // device pub → { snap, at }
    this.pairing = null;         // { role, code, key, topic, expiresAt, timer, resolve?, reject?, asking? }
    /** @type {null | ((name: string) => boolean | Promise<boolean>)} v3.101 asks the person at this machine before a device is paired (unset: the answer is no) */
    this.confirmPair = typeof o.confirmPair === 'function' ? o.confirmPair : null;
    this.limiter = new C.RateLimiter({ now: this.now });
    this.outgoing = [];          // commands this device sent: { id, pub, project, projectName, firstLine, status, reason?, at }
    this.snap = null;            // what we publish
    this.snapJson = '';
    this.sentJson = new Map();   // pub → last snapshot json sent to it
    this.seq = 0;
    this.pubTimer = null;
    this.lastPub = 0;
    this.handoffsOut = new Map(); // v3.29 projects this device hands off: id → record
    this.handoffsIn = new Map();  // projects offered to this device: id → record
    this.handoffAckMs = o.handoffAckMs || 30 * 1000;   // a peer with 'ho-ack' confirms an offer within this
    this.handoffAskMs = o.handoffAskMs || 10 * 60 * 1000;   // an offer nobody answers is dropped after this
    this.handoffIdleMs = o.handoffIdleMs || 2 * 60 * 1000;  // an accepted transfer with no chunk for this long is dropped
    // v3.29 the receiver's record of each handoff it applied (or tried to): id → { pub, status, applied?, reason?, sent, at }.
    // Kept in resultsFile (userData/link/handoff-results.json, no secrets) so a result survives a restart: one not yet
    // delivered is sent when the sender is back, and the sender can ask again (ho-query) at any time.
    this.resultsFile = o.resultsFile || null;
    this.results = this.loadResults();
    // v3.31/v3.32: what each connected peer said in its hello, and the machine data exchanged by capability
    this.appVersion = /^[0-9A-Za-z.+-]{1,20}$/.test(String(o.app || '')) ? String(o.app) : '';
    // v3.100 reading a remote project's session (cap 'sess')
    this.sessOut = new Map();     // `${pub}/${id}` → a subscription a device holds on one of our projects
    this.sessIn = new Map();      // id → { pub, project }: sessions on other machines this device reads
    this.sessOlders = new Map();   // v3.207 pub → times of its recent sess-older requests (rate limit)
    this.sessOpens = new Map();   // pub → times of its recent sess-open messages (rate limit)
    this.sessGapMs = o.sessGapMs || Math.ceil(1000 / C.SESS_FRAMES_PER_SEC);
    this.sessSweep = setInterval(() => this.sweepSess(), 30000);
    this.sessSweep.unref?.();
    this.peers = new Map();       // pub → { v, app, caps: string[] } (from its hello on this connection)
    this.res = null;              // this machine's resources (publishRes)
    this.catalog = null;          // this machine's project catalog (publishCatalog)
    this.sentRes = new Map();     // pub → json of the res last sent
    this.sentCatalog = new Map(); // pub → json of the catalog last sent ('off' after a "not shared any more")
    this.peerRes = new Map();     // pub → res received
    this.peerTrusts = new Map();  // v3.97 pub → does that machine run our tasks unattended (absent: an older peer, unknown)
    this.peerCatalog = new Map(); // pub → catalog received
    // v3.34 login relay (cap 'accounts'): this machine's account list, what peers allowed us to see, our relays there
    this.accounts = null;         // [{ id, label, state, email? }] (publishAccounts)
    this.sentAccounts = new Map(); // pub → json last sent ('off' after a "not shared any more")
    this.peerAccounts = new Map(); // pub → accounts received
    this.loginsOut = new Map();   // id → { id, pub, account, status: starting|waiting|sent|ok|failed, url?, prompt?, reason?, email?, at, timer }
    this.loginTimeoutMs = o.loginTimeoutMs || C.LOGIN_TIMEOUT_MS + 30000;   // the host side times out first
    // v3.35 reports of dispatched tasks this device ran: id → { pub, report: null (still running) | Report, sent, at }.
    // Kept in reportsFile (userData/link/reports-out.json, 0600, newest 50) so one not yet delivered is sent on reconnect.
    this.reportsFile = o.reportsFile || null;
    this.reportsOut = this.loadReports();
    // v3.33 project actions we asked a device for (proj-op): id → { pub, resolve, timer }
    this.projOps = new Map();
    this.projOpMs = o.projOpMs || 12000;
    // v3.48 dispatcher: every task (report) sent to a device, and the offline outbox (status 'held'), in tasksFile
    // (userData/link/tasks-out.json, 0600). The redacted task text stays only until the runner says it was typed, so a
    // held task can be sent on the device's next hello and one a restarted runner lost can be sent again.
    this.tasksFile = o.tasksFile || null;
    this.incomingFiles = new TF.Incoming();   // files of a task, until its cmd arrives
    this.outboxTtlMs = o.outboxTtlMs || OUTBOX_TTL_MS;
    this.tasks = this.loadTasks();
    this.sendLimiter = new C.RateLimiter({ now: this.now });   // outbox sends stay under the receiver's limit
    // v3.48 runner: the tasks devices sent here (id → { pub, project, state, reason?, why?, at }) in seenFile
    // (userData/link/tasks-seen.json, 0600, newest 200): a repeat is answered with its status, never typed twice
    this.seenFile = o.seenFile || null;
    this.seen = this.loadSeen();
    this.statusSent = new Map();   // id → { sig, at } of the last task-status sent (at most one per 5 s per task)
    // v3.48 incoming task-status / task-query are limited per device (a resync answers ≤300 open tasks at once)
    this.statusLimiter = new C.RateLimiter({ burst: 400, everyMs: 50, now: this.now });
    this.queryLimiter = new C.RateLimiter({ burst: 16, everyMs: 2000, now: this.now });
    this.log = o.log || ((...a) => console.warn('[link]', ...a));
    this.destroyed = false;
    this.devOut = new Map();     // device pub → [{ m, at }] late answers (acks, spoken replies) waiting for its next hello
    this.ctlConns = new Map();   // v3.121 phone controllers: pub → { conn, sentJson, statuses }
    this.awayOn = false;         // Away mode, pushed to phone controllers (setAway)
    if (o.meetings) this.setMeetings(o.meetings);
    this.ctlHq = 'idle';         // the HQ status the controller view shows (setCtlHq)
    this.ctlSeq = 0;
  }

  // --- swarm

  ensureSwarm() {
    if (this.swarm || this.destroyed) return this.swarm;
    this.swarm = this.swarmFactory({
      keyPair: this.keyPair,
      ...(this.bootstrap ? { bootstrap: this.bootstrap } : {}),
      // true = refuse: only trusted keys, plus anyone while a pairing code is open (they still need the code's proof)
      firewall: (remotePub) => !(C.trusted(this.devices, this.secrets, remotePub) || this.pairing),
    });
    this.swarm.on('connection', (conn) => this.onConnection(conn));
    for (const d of this.devices) if (this.secrets[d.pub]) this.swarm.join(C.pairTopic(this.secrets[d.pub]), { server: true, client: true });
    this.startOfflineRefresh();
    return this.swarm;
  }
  /** After a wake or an unlock: look every paired topic up again so a peer (the phone) that moved networks while the
   *  Mac slept or was locked is found at once, instead of waiting for the next discovery round or the heartbeat timeout. */
  nudge() {
    if (!this.swarm || this.destroyed) return 0;
    let n = 0;
    for (const d of this.devices) {
      if (!this.secrets[d.pub]) continue;
      try { const disc = this.swarm.join(C.pairTopic(this.secrets[d.pub]), { server: true, client: true }); disc?.refresh?.()?.catch?.(() => {}); n++; } catch { /* the next round retries */ }
    }
    return n;
  }
  /** A known controller that is offline may have moved networks: announce its topic again every minute (cheap: one
   *  refresh per offline controller), not only after a wake or an unlock. */
  startOfflineRefresh(ms = 60000) {
    if (this.offlineTimer || this.destroyed) return;
    this.offlineTimer = setInterval(() => this.refreshOffline(), ms);
    this.offlineTimer.unref?.();
  }
  refreshOffline() {
    if (!this.swarm || this.destroyed) return 0;
    let n = 0;
    for (const d of this.devices) {
      if (!this.secrets[d.pub] || !C.isController(this.devices, this.secrets, d.pub) || this.ctlConns.has(d.pub)) continue;
      try { const disc = this.swarm.join(C.pairTopic(this.secrets[d.pub]), { server: true, client: true }); disc?.refresh?.()?.catch?.(() => {}); n++; } catch { /* the next round retries */ }
    }
    return n;
  }
  async maybeStopSwarm() {
    if (!this.swarm || this.devices.length || this.pairing) return;
    clearInterval(this.offlineTimer); this.offlineTimer = null;
    const s = this.swarm;
    this.swarm = null;
    await s.destroy().catch(() => {});
  }

  onConnection(conn) {
    conn.on('error', () => {});
    const remote = C.hex(conn.remotePublicKey);
    const device = C.trusted(this.devices, this.secrets, remote);
    if (device) return this.session(conn, device, null);
    if (this.pairing) return this.pairSession(conn, remote);
    conn.destroy();
  }

  /** Reads lines from a connection; `handle` gets each JSON value. Oversized frames close it. */
  reader(conn, handle) {
    const r = new C.LineReader(handle);
    conn.on('data', (chunk) => { if (!r.push(chunk)) conn.destroy(); });
  }
  write(conn, m) {
    const line = C.encode(m);
    if (line && conn && !conn.destroyed) conn.write(line);
  }
  /**
   * A late answer for a phone (a send ack, a spoken reply): written to the device's CURRENT connection, so it survives a
   * reconnect. A device that is offline gets it on its next hello, for a few minutes (DEV_OUT_TTL_MS, DEV_OUT_MAX messages).
   */
  toDevice(pub, m, via) {
    const cc = this.ctlConns.get(pub);
    if (cc && !cc.conn.destroyed) return void this.write(cc.conn, m);
    if (!cc && via && !via.destroyed) return void this.write(via, m);   // the connection that asked, when none is registered as the device's session
    if (!this.devOut) this.devOut = new Map();
    const list = this.devOut.get(pub) || [];
    list.push({ m, at: this.now() });
    while (list.length > DEV_OUT_MAX) list.shift();
    this.devOut.set(pub, list);
  }
  /** Deliver what toDevice held for this device (its hello arrived); expired messages are dropped. */
  flushDevOut(pub) {
    const list = this.devOut && this.devOut.get(pub);
    if (!list) return;
    const cc = this.ctlConns.get(pub);
    if (!cc) return;   // keep the held messages until a controller connection exists
    this.devOut.delete(pub);
    for (const e of list) if (this.now() - e.at <= DEV_OUT_TTL_MS) this.write(cc.conn, e.m);
  }

  // --- pairing

  /** Shows a one-time code (this device invites). Resolves at once; 'paired' fires when the other side joins. */
  async invite({ kind = null } = {}) {
    await this.cancelPairing();
    const code = C.makeCode();
    // v3.121 kind 'controller': a phone pairing (QR); the device it adds is a controller, never a remote office
    const d = this.startPairing('inviter', code, undefined, undefined, kind === 'controller' ? 'controller' : null);
    await d.flushed().catch(() => {});   // announced on the DHT before the code is shown
    return { code, expiresAt: this.pairing?.expiresAt || 0 };
  }
  /** Enters a code shown on the other device. Resolves with the new device, rejects on a bad code or timeout. */
  join(text) {
    const code = C.normalizeCode(text);
    if (!code) return Promise.reject(new Error('bad-code'));
    return this.cancelPairing().then(() => new Promise((resolve, reject) => this.startPairing('joiner', code, resolve, reject)));
  }
  startPairing(role, code, resolve, reject, kind = null) {
    const { topic, key } = C.pairSecrets(code);
    const expiresAt = this.now() + C.PAIR_TTL_MS;
    const timer = setTimeout(() => this.cancelPairing(new Error('expired')), C.PAIR_TTL_MS);
    timer.unref?.();
    // the joiner looks the topic up again every few seconds: the inviter may announce after its first lookup
    const retry = role === 'joiner' ? setInterval(() => discovery.refresh().catch(() => {}), 3000) : null;
    retry?.unref?.();
    this.pairing = { role, code, key, topic, expiresAt, timer, retry, resolve, reject, kind };
    const discovery = this.ensureSwarm().join(topic, { server: role === 'inviter', client: role === 'joiner' });
    this.emit('change');
    return discovery;
  }
  async cancelPairing(err) {
    const p = this.pairing;
    if (!p) return;
    this.pairing = null;
    clearTimeout(p.timer);
    clearInterval(p.retry);
    p.reject?.(err || new Error('cancelled'));
    await this.swarm?.leave(p.topic).catch(() => {});
    this.emit('change');
    await this.maybeStopSwarm();
  }

  pairSession(conn, remote) {
    const p = this.pairing;
    let done = false;
    const fail = () => { if (!done) conn.destroy(); };
    // v3.101 the person at each machine confirms the pairing (first the joiner's, then the inviter's): time for both
    const t = setTimeout(fail, C.PAIR_CONFIRM_MS);
    t.unref?.();
    const hello = () => this.write(conn, { t: 'pair-hello', name: this.name, proof: C.pairProof(p.key, p.role, this.pub, remote), ...(p.kind ? { kind: p.kind } : {}) });
    const ask = (name) => (this.confirmPair ? Promise.resolve().then(() => this.confirmPair?.(name)).catch(() => false) : Promise.resolve(false));   // fail closed: nobody to ask = no
    // the inviter names itself at once; the joiner proves the code (its pair-hello) only after its person said yes
    if (p.role === 'inviter') hello();
    let device = null;
    let invalid = 0;   // a paired phone's first session runs on this reader: the same 20-invalid limit as ctlSession
    let confirmed = false;   // the person at this machine said yes on this connection
    const finish = () => {
      done = true;
      clearTimeout(t);
      const resolve = p.resolve;
      this.pairing = null;
      clearTimeout(p.timer);
      clearInterval(p.retry);
      this.swarm?.leave(p.topic).catch(() => {});
      resolve?.(device);
      this.session(conn, device, 'paired');
    };
    this.reader(conn, (raw) => {
      if (device) return device.kind === 'controller' ? this.handleCtl(conn, device, raw, () => { if (++invalid > 20) conn.destroy(); }) : this.handle(conn, device, raw);    // the same stream carries the session once paired
      const m = C.validatePair(raw);
      if (!m || this.pairing !== p) return fail();
      if ((m.kind || null) !== (p.kind || null)) return fail();   // v3.121 a phone never joins a desktop code, nor a desktop a phone code
      if (m.t === 'pair-hello') {
        const theirs = p.role === 'inviter' ? 'joiner' : 'inviter';
        if (!C.proofOk(p.key, theirs, remote, this.pub, m.proof)) return fail();
        if (confirmed || p.asking) return fail();              // one question per code at a time
        p.asking = true;
        ask(m.name).then((yes) => {
          p.asking = false;
          if (this.pairing !== p || done) return fail();
          if (yes !== true) { fail(); this.cancelPairing(new Error('declined')).catch(() => {}); return; }   // the code is closed
          if (conn.destroyed) return;                          // the other side gave up meanwhile: the code stays open
          confirmed = true;
          if (p.role !== 'inviter') return hello();            // the joiner now waits for pair-ok
          const secret = crypto.randomBytes(32).toString('hex');
          device = this.addDevice(remote, m.name, secret, p.kind);
          this.write(conn, { t: 'pair-ok', name: this.name, secret, proof: C.pairProof(p.key, 'ok', this.pub, remote), ...(p.kind ? { kind: p.kind } : {}) });
          finish();
        });
      } else if (m.t === 'pair-ok' && p.role === 'joiner' && confirmed) {
        if (!C.proofOk(p.key, 'ok', remote, this.pub, m.proof)) return fail();
        device = this.addDevice(remote, m.name, m.secret, p.kind);
        finish();
      } else return fail();
    });
    conn.on('close', () => clearTimeout(t));
  }

  addDevice(pub, name, secret, kind = null) {
    const device = kind === 'controller' ? { pub, name: C.deviceName(name), addedAt: this.now(), own: false, allowHandoff: false, allowAccounts: false, allowRemoteDesktop: false, shareClipboard: true, kind: 'controller', ctl: true } : { pub, name: C.deviceName(name), addedAt: this.now(), own: true, allowHandoff: false, allowAccounts: false, allowRemoteDesktop: false, shareClipboard: true };   // v3.101 pairing IS "this is my own computer"; handoffs and sign-in keep their own opt-ins (OFF)
    this.devices = [...this.devices.filter((d) => d.pub !== pub), device];
    this.secrets[pub] = secret;
    this.swarm?.join(C.pairTopic(secret), { server: true, client: true });
    this.persist();
    this.emit('paired', device);
    return device;
  }

  // --- trusted sessions

  session(conn, device, _why) {
    if (device.kind === 'controller') return this.ctlSession(conn, device, _why);   // v3.121
    const old = this.conns.get(device.pub);
    if (old && old !== conn) {
      old.destroy();
      // the old close handler returns early for a replaced connection: a transfer cannot survive it
      for (const h of this.handoffsOut.values()) if (h.pub === device.pub && h.stage === 'sending') h.finish?.({ ok: false, reason: 'offline' });
      for (const h of [...this.handoffsIn.values()]) if (h.pub === device.pub && h.stage === 'receiving') this.dropIn(h, 'offline', false);
    }
    this.conns.set(device.pub, conn);
    this.sentJson.delete(device.pub);
    this.forgetPeer(device.pub);   // a new connection: no capability is known until its hello
    this.dropLogins(device.pub);   // a relay does not survive its connection (either side)
    this.dropRd(device.pub, 'offline');   // v3.212 a remote desktop session does not survive the link connection
    let invalid = 0;
    if (_why !== 'paired') this.reader(conn, (raw) => this.handle(conn, device, raw, () => { if (++invalid > 20) conn.destroy(); }));
    // heartbeat: ping every heartbeatMs; no data at all for HEARTBEAT_MISSES of them = the peer is gone
    const beat = setInterval(() => this.write(conn, { t: 'ping' }), this.heartbeatMs);
    beat.unref?.();
    const silence = setTimeout(() => conn.destroy(), this.heartbeatMs * C.HEARTBEAT_MISSES);
    silence.unref?.();
    conn.on('data', () => silence.refresh());
    conn.on('close', () => {
      clearInterval(beat);
      clearTimeout(silence);
      // v3.100 a subscription lives on one connection and ends with it
      for (const s of [...this.sessOut.values()]) if (s.conn === conn) this.endSess(s.key, null, 'offline');
      if (this.conns.get(device.pub) !== conn) return;
      this.dropSessIn(device.pub, 'offline');
      this.conns.delete(device.pub);
      this.remotes.delete(device.pub);
      const seenCheck = this.peerHas(device.pub, 'task-status');   // before the peer is forgotten
      this.forgetPeer(device.pub);
      this.dropLogins(device.pub);
      this.dropRd(device.pub, 'offline');   // the media stream must not outlive the link connection
      for (const [id, o] of [...this.projOps]) if (o.pub === device.pub) this.endProjOp(id, { ok: false, reason: 'offline' });
      // its answers came on this connection: a command still sent or queued will never hear its outcome
      // (a task's record is the same object: the tasks-out rules below decide it)
      for (const o of this.outgoing) if (o.pub === device.pub && !this.tasks.has(o.id) && (o.status === 'sent' || o.status === 'queued')) o.status = 'unknown';
      // v3.48 a task sent but never confirmed goes back to the outbox; the others are asked about on the next hello
      // An older runner (no cap task-status) has no repeat check and may type it meanwhile: what reached it is never
      // sent again (unknown → lost on the next hello)
      for (const r of this.tasks.values()) if (r.pub === device.pub && (r.status === 'sent' || r.status === 'queued')) {
        if (!seenCheck) { r.status = 'unknown'; delete r.text; } else Object.assign(r, r.status === 'sent' && r.text ? { status: 'held', reason: 'offline' } : { status: 'unknown' });
      }
      this.saveTasks();
      for (const h of this.handoffsOut.values()) if (h.pub === device.pub) h.finish?.({ ok: false, reason: 'offline' });
      // an offer or transfer dies with the connection; one being applied finishes and reports on the next connection
      for (const h of [...this.handoffsIn.values()]) if (h.pub === device.pub && h.stage !== 'applying') this.dropIn(h, 'offline', false);
      this.emit('change');
    });
    this.write(conn, this.helloMsg());
    let sent = false;
    for (const [id, r] of this.results) if (r.pub === device.pub && !r.sent && (r.status === 'applied' || r.status === 'not-applied')) {
      this.write(conn, this.resultMsg(id, r));
      r.sent = sent = true;
    }
    if (sent) this.saveResults();
    this.flushTo(device.pub, conn);
    this.emit('change');
  }

  handle(conn, device, raw, onInvalid = () => {}) {
    const d = C.trusted(this.devices, this.secrets, device.pub);   // checked on every message: removal revokes at once
    if (!d) return conn.destroy();
    const m = C.validateMessage(raw);
    if (!m) {
      // never drop an offer silently: the sender is told, in a message every version understands
      if (raw && raw.t === 'ho-offer' && C.validateMessage({ t: 'ho-query', id: raw.id })) this.write(conn, { t: 'ho-answer', id: raw.id, ok: false, reason: 'bad-data' });
      return onInvalid();
    }
    if (m.t === 'hello') {
      // the local name wins; the remote name is only a default at pairing. Its caps decide what it is sent (v3.31).
      this.peers.set(d.pub, { v: m.v, app: m.app || '', caps: m.caps || [] });
      this.flushRes(d.pub, conn);
      this.flushCatalog(d.pub, conn);
      this.flushReports(d.pub, conn);
      this.flushAccounts(d.pub, conn);
      this.resync(d.pub, conn);
      this.resendOffers(d.pub, conn);
      this.pumpOutbox();
      this.emit('change');
    } else if (m.t === 'res') {
      this.peerRes.set(d.pub, m.res);
      if (typeof m.trusted === 'boolean') this.peerTrusts.set(d.pub, m.trusted); else this.peerTrusts.delete(d.pub);   // v3.97 display only
      this.emit('change');
    } else if (m.t === 'catalog') {
      if (m.catalog.shared) this.peerCatalog.set(d.pub, m.catalog.projects); else this.peerCatalog.delete(d.pub);
      this.emit('change');
    } else if (m.t === 'state') {
      const prev = this.remotes.get(d.pub)?.snap || null;
      this.remotes.set(d.pub, { snap: m.snap, at: this.now() });
      this.emit('remote', d, m.snap, prev);
      this.emit('change');
    } else if (m.t === 'cmd-file') {
      if (C.mayCommand(this.devices, this.secrets, d.pub)) this.incomingFiles.add(d.pub, m);
    } else if (m.t === 'cmd') {
      this.receiveCommand(conn, d, m);
    } else if (m.t === 'sess-open') {
      this.receiveSessOpen(conn, d, m);
    } else if (m.t === 'sess-keep') {
      const s = this.sessOut.get(`${d.pub}/${m.id}`);
      if (s) s.keptAt = this.now();
    } else if (m.t === 'sess-close') {
      this.endSess(`${d.pub}/${m.id}`, null, 'closed');
    } else if (m.t === 'sess-items') {
      const s = this.sessIn.get(m.id);   // only for a subscription this device opened with that peer
      if (s && s.pub === d.pub) this.emit('sess-items', { id: m.id, pub: d.pub, project: s.project, seq: m.seq, items: m.items, reset: m.reset === true });
    } else if (m.t === 'sess-end') {
      const s = this.sessIn.get(m.id);
      if (s && s.pub === d.pub) { this.sessIn.delete(m.id); this.emit('sess-end', { id: m.id, pub: d.pub, project: s.project, reason: m.reason }); }
    } else if (m.t === 'proj-op') {
      this.receiveProjOp(conn, d, m);
    } else if (m.t === 'proj-op-status') {
      const o = this.projOps.get(m.id);
      if (o && o.pub === d.pub) this.endProjOp(m.id, { ok: m.ok, ...(m.reason ? { reason: m.reason } : {}) });
    } else if (m.t === 'cmd-status') {
      const o = this.outgoing.find((x) => x.id === m.id && x.pub === d.pub);
      const r = this.tasks.get(m.id);
      if (o && o !== r) { o.status = m.status; o.reason = m.reason; }
      if (r && r.pub === d.pub && !TASK_DONE.has(r.status)) {
        // the receiver's limit refused an outbox send: back to the outbox, tried again later (paced)
        if (m.status === 'rejected' && m.reason === 'rate-limited' && r.text && r.held) Object.assign(r, { status: 'held', reason: 'paced' });
        else { r.status = m.status; if (m.reason) r.reason = m.reason; else delete r.reason; if (m.status !== 'queued') delete r.text; }
        this.saveTasks();
      }
      if (o || r) this.emit('change');
    } else if (m.t === 'task-status') {
      if (this.statusLimiter.take(d.pub)) this.onTaskStatus(d, m);
    } else if (m.t === 'task-query') {
      if (this.peerHas(d.pub, 'task-status') && this.queryLimiter.take(d.pub)) for (const id of m.ids) this.write(conn, this.statusMsg(id, d.pub));
    } else if (m.t === 'task-cancel') {
      const s = this.seen.get(m.id);
      if (!this.peerHas(d.pub, 'task-status') || !s || s.pub !== d.pub) { if (this.peerHas(d.pub, 'task-status')) this.write(conn, this.statusMsg(m.id, d.pub)); }
      else this.emit('task-cancel', { device: d, id: m.id, project: s.project, answer: () => { const c = this.conns.get(d.pub); if (c) this.write(c, this.statusMsg(m.id, d.pub)); } });
    } else if (m.t === 'cmd-report') {
      // v3.35 the report of a task we dispatched there; the host keeps only ids it dispatched
      const o = this.outgoing.find((x) => x.id === m.id && x.pub === d.pub);
      if (o) { o.status = 'reported'; }
      const tr = this.tasks.get(m.id);
      if (tr && tr.pub === d.pub && tr.status !== 'reported') { tr.status = 'reported'; delete tr.reason; delete tr.text; delete tr.why; this.saveTasks(); }
      const { t: _t, id, ...report } = m;
      // acknowledged every time (the sender resends until it hears this); a repeat is dropped by the host (main)
      if (this.peerHas(d.pub, 'report')) this.write(conn, { t: 'cmd-report-ack', id });
      this.emit('report', { device: d, id, report });
      this.emit('change');
    } else if (m.t === 'cmd-report-ack') {
      // v3.35 the dispatcher has the report: it is no longer resent
      const r = this.reportsOut.get(m.id);
      if (r && r.pub === d.pub && r.report && !r.sent) { r.sent = true; this.saveReports(); }
    } else if (m.t.startsWith('rd-')) {
      this.handleRd(conn, d, m);
    } else if (m.t.startsWith('acct-') || m.t.startsWith('login-')) {
      this.handleLogin(conn, d, m);
    } else if (m.t === 'ho-offer') {
      this.receiveOffer(conn, d, m);
    } else if (m.t === 'ho-mcp') {
      const hin = this.handoffsIn.get(m.id);
      if (hin && hin.pub === d.pub && hin.wantMcp && hin.stage === 'receiving') {
        // only names that were offered and that this side left checked
        const allow = new Set((hin.offer.mcp?.names || []).filter((n) => !hin.mcpAllow || hin.mcpAllow.includes(n)));
        hin.mcp = {
          servers: Object.fromEntries(Object.entries(m.servers || {}).filter(([n]) => allow.has(n))),
          office: (Array.isArray(m.office) ? m.office : []).filter((s) => allow.has(s?.name)),
        };
      }
    } else if (m.t === 'ho-ack') {
      const h = this.handoffsOut.get(m.id);
      if (h && h.pub === d.pub) clearTimeout(h.ackTimer);
    } else if (m.t === 'ho-chunk') {
      this.receiveChunk(d, m);
    } else if (m.t === 'ho-answer' || m.t === 'ho-result') {
      const h = this.handoffsOut.get(m.id);
      const hin = m.t === 'ho-result' ? this.handoffsIn.get(m.id) : null;
      if (h && h.pub === d.pub && !h.done && m.t === 'ho-answer') { h.wantMcp = m.mcp === true; h.mcpPick = m.pick; }
      if (h && h.pub === d.pub && !h.done) (m.t === 'ho-answer' ? h.onAnswer : h.onResult)?.(m);
      else if (hin && hin.pub === d.pub) {
        // the sender gave up (timeout, changed): drop the offer; one being applied must not be adopted any more
        if (hin.stage === 'applying') hin.cancelled = true;
        else this.dropIn(hin, m.reason || 'cancelled', false);
      } else if (m.t === 'ho-result' && (!h || h.pub === d.pub)) this.emit('handoff-late-result', { device: d, id: m.id, ok: m.ok, applied: m.applied, reason: m.reason });
    } else if (m.t === 'ho-query') {
      this.write(conn, { t: 'ho-status', id: m.id, ...this.statusOf(d.pub, m.id) });
    } else if (m.t === 'ho-status') {
      this.emit('handoff-status', { device: d, id: m.id, status: m.status, applied: m.applied, reason: m.reason });
    }
  }

  // --- persisted handoff results (receiver) and the sender's "ask again"

  loadResults() {
    const out = new Map();
    if (!this.resultsFile) return out;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.resultsFile, 'utf8')); } catch { return out; }
    for (const [id, r] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (!r || typeof r !== 'object' || typeof r.pub !== 'string') continue;
      // an apply cut off by a restart: what landed on disk is not known
      const status = r.status === 'applying' ? 'unknown' : r.status;
      if (['applied', 'not-applied', 'unknown'].includes(status)) out.set(id, { pub: r.pub, status, applied: r.applied, reason: r.reason, sent: r.sent === true, at: Number(r.at) || 0 });
    }
    return out;
  }
  saveResults() {
    if (!this.resultsFile) return;
    const keep = [...this.results].sort((x, y) => y[1].at - x[1].at).slice(0, 50);   // the newest 50 are plenty
    this.results = new Map(keep);
    try {
      fs.mkdirSync(path.dirname(this.resultsFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.resultsFile, JSON.stringify(Object.fromEntries(keep), null, 2), { mode: 0o600 });
    } catch { /* best effort */ }
  }
  setResult(id, pub, status, extra = {}) {
    this.results.set(id, { pub, status, sent: false, at: this.now(), ...extra });
    this.saveResults();
  }
  resultMsg(id, r) {
    return { t: 'ho-result', id, ok: r.status === 'applied', ...(r.reason ? { reason: r.reason } : {}), ...(r.applied ? { applied: r.applied } : {}) };
  }
  /** The answer to ho-query: from the record, else still applying = unknown, else it never got that far = not-applied. */
  statusOf(pub, id) {
    const r = this.results.get(id);
    if (r && r.pub === pub) return { status: r.status, ...(r.applied ? { applied: r.applied } : {}), ...(r.reason ? { reason: r.reason } : {}) };
    const h = this.handoffsIn.get(id);
    if (h && h.pub === pub && h.stage === 'applying') return { status: 'unknown' };
    return { status: 'not-applied' };
  }
  /** Sender: asks a device again for the outcome of a handoff ('handoff-status' answers). False when it is offline. */
  queryHandoff(pub, id) {
    const conn = this.conns.get(pub);
    if (!conn || conn.destroyed || !C.validateMessage({ t: 'ho-query', id })) return false;
    this.write(conn, { t: 'ho-query', id });
    return true;
  }

  // --- project handoff (v3.29): offer → answer → chunks (pack, then bundle) → result

  /**
   * Offers a project to a paired device and, once accepted, sends its data. Resolves with the receiver's result.
   * A failure decided here (timeout, beforeSend) is also told to the receiver so it drops the offer. A failure after
   * all data was sent (timeout or connection lost while the receiver applies) is `unknown: true` with the id: the
   * receiver may still apply it and reports through 'handoff-late-result'.
   * @param {string} pub @param {{ name: string, dir: string, git: any }} offer @param {any} parts
   * @param {{ answerMs?: number, resultMs?: number, beforeSend?: () => Promise<string | null> | string | null, onStart?: (h: any) => void, retryOf?: string }} [o]
   * @returns {Promise<{ ok: boolean, reason?: string, applied?: string, unknown?: boolean, id?: string }>}
   */
  offerHandoff(pub, offer, parts, { answerMs = 10 * 60 * 1000, resultMs = 60 * 60 * 1000, beforeSend, onStart, retryOf } = {}) {
    const conn = this.conns.get(pub);
    if (!conn) return Promise.resolve({ ok: false, reason: 'offline' });
    // v3.230 parts of a v2 offer are file sources ({ file, size, sha }); a peer without 'ho2' only understands the buffer form
    const v2 = Boolean(parts.v2);
    if (v2 && !this.peerHas(pub, 'ho2')) return Promise.resolve({ ok: false, reason: 'peer-outdated' });
    const id = crypto.randomBytes(8).toString('hex');
    const sum = (b) => (!b ? null : v2 ? { size: b.size, sha: b.sha } : { size: b.length, sha: crypto.createHash('sha256').update(b).digest('hex') });
    const len = (b) => (!b ? 0 : v2 ? b.size : b.length);
    const h = { id, pub, name: C.cleanLine(offer.name, 60), stage: 'asking', sent: 0, total: len(parts.pack) + len(parts.bundle), partsTotal: parts.bundle ? 2 : 1, partsDone: 0, part: '', at: this.now() };
    this.handoffsOut.set(id, h);
    try { onStart?.(h); } catch { /* the observer must not break the transfer */ }
    return new Promise((resolve) => {
      let timer = setTimeout(() => h.finish({ ok: false, reason: 'timeout' }), answerMs);
      h.finish = (r, fromPeer = false) => {
        if (h.done) return;
        h.done = true;
        clearTimeout(timer);
        clearTimeout(h.ackTimer);
        const conn = h.conn;
        if (!r.ok && !fromPeer) {
          if (!conn.destroyed) this.write(conn, { t: 'ho-result', id, ok: false, reason: r.reason === 'cancelled-by-user' ? 'cancelled' : r.reason === 'not-delivered' ? 'timeout' : r.reason });   // the wire knows one cancel reason
          if (h.stage === 'applying') r = { ...r, unknown: true, id };
        }
        Object.assign(h, { stage: r.ok ? 'done' : r.unknown ? 'unknown' : 'failed', reason: r.reason, applied: r.applied });
        this.emit('change');
        resolve(r);
      };
      h.onAnswer = async (m) => {
        if (!m.ok) return h.finish({ ok: false, reason: m.reason || 'declined' }, true);
        if (h.stage !== 'asking') return;
        clearTimeout(timer);
        clearTimeout(h.ackTimer);   // an answer proves delivery
        const conn = h.conn;
        timer = setTimeout(() => h.finish({ ok: false, reason: 'timeout' }), resultMs);
        h.stage = 'sending';
        this.emit('change');
        try {
          const why = beforeSend ? await beforeSend() : null;
          if (why) return h.finish({ ok: false, reason: why });
          if (h.wantMcp && parts.mcp) {
            const want = (n) => !h.mcpPick || h.mcpPick.includes(n);   // only what the receiver left checked
            this.write(conn, { t: 'ho-mcp', id, servers: Object.fromEntries(Object.entries(parts.mcp.servers).filter(([n]) => want(n))), office: parts.mcp.office.filter((s) => want(s.name)) });
          }
          await this.stream(conn, h, 'pack', parts.pack);
          if (parts.bundle) await this.stream(conn, h, 'bundle', parts.bundle);
          if (!h.done) { h.stage = 'applying'; this.emit('change'); }
        } catch { h.finish({ ok: false, reason: 'offline' }); }
      };
      h.onResult = (m) => h.finish({ ok: m.ok, ...(m.reason ? { reason: m.reason } : {}), ...(m.applied ? { applied: m.applied } : {}) }, true);
      h.conn = conn;
      h.offerMsg = { t: 'ho-offer', id, ...(v2 ? { v: 2 } : {}), name: offer.name, dir: offer.dir, engine: 'claude', git: offer.git, ...(/** @type {any} */ (offer).mcp ? { mcp: /** @type {any} */ (offer).mcp } : {}), pack: sum(parts.pack), bundle: sum(parts.bundle), ...(retryOf ? { retryOf } : {}) };
      this.sendOffer(h, conn);
      this.emit('change');
    });
  }
  /** Writes the offer. A peer with 'ho-ack' must confirm it, else the handoff ends as 'not-delivered'. */
  sendOffer(h, conn) {
    h.conn = conn;
    clearTimeout(h.ackTimer);
    this.write(conn, h.offerMsg);
    if (!this.peerHas(h.pub, 'ho-ack')) return;
    h.ackTimer = setTimeout(() => h.finish({ ok: false, reason: 'not-delivered' }), this.handoffAckMs);
    h.ackTimer.unref?.();
  }
  /** A new connection replaced the old one: an unanswered offer may have been lost with it, so it goes again. */
  resendOffers(pub, conn) {
    for (const h of this.handoffsOut.values()) {
      if (h.pub !== pub || h.done || h.stage !== 'asking' || h.conn === conn) continue;
      if (this.peerHas(pub, 'ho-ack')) { this.sendOffer(h, conn); continue; }
      // an older receiver cannot tell a re-send from a second offer: end it, so ho-result drops its stale card
      h.conn = conn;
      h.finish({ ok: false, reason: 'offline' });
    }
  }
  async stream(conn, h, part, src) {
    let last = 0;
    h.part = part;
    // v3.230 a file source is read piece by piece (bounded memory); a Buffer is the legacy form
    const pieces = Buffer.isBuffer(src)
      ? (function* () { for (let off = 0, seq = 0; off < src.length; off += C.CHUNK, seq++) yield { seq, data: src.subarray(off, off + C.CHUNK) }; })()
      : HS.readChunks(src.file, C.CHUNK);
    for await (const p of pieces) {
      if (conn.destroyed || h.done) throw new Error('closed');
      const line = C.encode({ t: 'ho-chunk', id: h.id, part, seq: p.seq, data: p.data.toString('base64') });
      if (!conn.write(line)) await new Promise((r) => { const go = () => { conn.off('drain', go); conn.off('close', go); r(); }; conn.on('drain', go); conn.on('close', go); });
      h.sent += p.data.length;
      if (this.now() - last > 250) { last = this.now(); this.emit('change'); }
    }
    h.partsDone++;
    this.emit('change');
  }
  /** Stops a transfer this device sends or receives (not one already being applied). False when nothing could be stopped. */
  cancelHandoff(id) {
    const h = this.handoffsOut.get(id);
    if (h) { if (h.done || (h.stage !== 'asking' && h.stage !== 'sending')) return false; h.finish({ ok: false, reason: 'cancelled-by-user' }); return true; }
    const hin = this.handoffsIn.get(id);
    if (!hin || hin.stage === 'applying') return false;
    if (hin.stage === 'asking') return this.answerHandoff(id, false, 'cancelled') !== false;
    this.dropIn(hin, 'cancelled');
    return true;
  }

  receiveOffer(conn, d, m) {
    const answer = (ok, reason) => this.write(conn, { t: 'ho-answer', id: m.id, ok, ...(reason ? { reason } : {}) });
    if (!C.mayHandoff(this.devices, this.secrets, d.pub)) { this.emit('handoff-refused', { device: d, offer: m, reason: 'not-allowed' }); return answer(false, 'not-allowed'); }
    const ack = () => { if (this.peerHas(d.pub, 'ho-ack')) this.write(conn, { t: 'ho-ack', id: m.id }); };
    const known = this.handoffsIn.get(m.id);
    if (known && known.pub === d.pub) { known.conn = conn; return ack(); }   // re-sent: same card, new connection
    if (this.handoffsIn.size) return answer(false, 'in-progress');
    const h = { id: m.id, pub: d.pub, conn, offer: m, stage: 'asking', parts: { pack: [], bundle: [] }, bytes: { pack: 0, bundle: 0 }, seq: { pack: 0, bundle: 0 }, at: this.now() };
    if (m.v === 2) {   // v3.230 the parts are written to files as they arrive, never held whole in memory
      const base = path.join(os.tmpdir(), `agent-office-handoff-${m.id}`);
      h.files = { pack: `${base}.pack`, bundle: `${base}.bundle` };
      h.sinks = {};
    }
    this.handoffsIn.set(m.id, h);
    h.timer = setTimeout(() => { if (this.handoffsIn.get(m.id) === h && h.stage === 'asking') { this.write(h.conn, { t: 'ho-answer', id: m.id, ok: false, reason: 'timeout' }); this.dropIn(h, 'timeout', false); } }, this.handoffAskMs);
    h.timer.unref?.();
    ack();
    try { this.emit('handoff-offer', { device: d, offer: m }); }
    catch (e) {
      this.log('handoff offer failed', String(e && e.message));
      answer(false, 'apply-failed');
      return this.dropIn(h, 'apply-failed', false);
    }
    this.emit('change');
  }
  /** The person's answer to an offer. Returns false when there is no such open offer. */
  answerHandoff(id, accept, reason = 'declined', /** @type {{ mcp?: string[] }} */ { mcp } = {}) {
    const h = this.handoffsIn.get(id);
    if (!h || h.stage !== 'asking') return false;
    // v3.101 paused, or "Accept handoffs" turned off, since the offer came: a yes no longer counts
    if (accept && !C.mayHandoff(this.devices, this.secrets, h.pub)) { this.refuseIn(h); return false; }
    clearTimeout(h.timer);
    if (!accept) { this.write(h.conn, { t: 'ho-answer', id, ok: false, reason }); this.discardSinks(h); this.handoffsIn.delete(id); }
    else {
      h.stage = 'receiving';
      h.timer = setTimeout(() => { if (this.handoffsIn.get(id) === h && h.stage === 'receiving') this.dropIn(h, 'timeout'); }, this.handoffIdleMs);
      h.timer.unref?.();
      // mcp: the names to accept, or undefined for all offered
      const pick = Array.isArray(mcp) ? mcp : undefined;
      h.mcpAllow = pick;
      h.wantMcp = Boolean(h.offer.mcp?.names.length) && pick?.length !== 0;
      this.write(h.conn, { t: 'ho-answer', id, ok: true, ...(h.wantMcp ? { mcp: true, ...(pick ? { pick } : {}) } : {}) });
    }
    this.emit('change');
    return true;
  }
  dropIn(h, reason, tell = true) {
    clearTimeout(h.timer);
    if (tell) this.write(h.conn, { t: 'ho-result', id: h.id, ok: false, reason });
    this.discardSinks(h);
    this.handoffsIn.delete(h.id);
    this.emit('handoff-failed', { offer: h.offer, reason });
    this.emit('change');
  }
  /** v3.101 An incoming handoff that is no longer allowed is refused in the message its stage expects. */
  refuseIn(h) {
    if (h.stage === 'asking') { this.write(h.conn, { t: 'ho-answer', id: h.id, ok: false, reason: 'not-allowed' }); this.dropIn(h, 'not-allowed', false); }
    else this.dropIn(h, 'not-allowed');
  }
  /** v3.101 Pause, or "Accept handoffs" off, also ends what that device has in flight here: an open offer and a
   *  transfer still arriving. One that is already being applied finishes (stopping there could leave half a project). */
  dropDisallowedIn(pub) {
    if (C.mayHandoff(this.devices, this.secrets, pub)) return;
    for (const h of [...this.handoffsIn.values()]) if (h.pub === pub && h.stage !== 'applying') this.refuseIn(h);
  }
  receiveChunk(d, m) {
    const h = this.handoffsIn.get(m.id);
    if (!h || h.pub !== d.pub || h.stage !== 'receiving') return;
    if (!C.mayHandoff(this.devices, this.secrets, h.pub)) return this.refuseIn(h);   // v3.101 checked again on every chunk
    const want = h.offer[m.part];
    if (!want || m.seq !== h.seq[m.part] || (m.part === 'bundle' && h.bytes.pack < h.offer.pack.size)) return this.dropIn(h, 'bad-data');
    const buf = Buffer.from(m.data, 'base64');
    if (h.sinks) return this.receiveChunkV2(d, h, m, buf, want);
    if (h.bytes[m.part] + buf.length > want.size) return this.dropIn(h, 'too-large');
    h.timer?.refresh?.();
    h.parts[m.part].push(buf);
    h.bytes[m.part] += buf.length;
    h.seq[m.part]++;
    if (h.bytes.pack < h.offer.pack.size || (h.offer.bundle && h.bytes.bundle < h.offer.bundle.size)) return;
    const parts = { pack: Buffer.concat(h.parts.pack), bundle: h.offer.bundle ? Buffer.concat(h.parts.bundle) : null };
    const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
    if (sha(parts.pack) !== h.offer.pack.sha || (parts.bundle && sha(parts.bundle) !== h.offer.bundle.sha)) return this.dropIn(h, 'checksum');
    this.beginApply(d, h, parts);
  }
  /** The data is complete and verified: the receiver applies it (the 'handoff-data' listener) and answers with done(). */
  beginApply(d, h, parts) {
    clearTimeout(h.timer);
    h.stage = 'applying';
    h.parts = null;
    this.setResult(h.id, h.pub, 'applying');   // a restart from here on answers ho-query with 'unknown'
    this.emit('change');
    const done = (/** @type {{ ok: boolean, reason?: string, applied?: string }} */ r) => {
      if (this.handoffsIn.get(h.id) !== h) { parts.cleanup?.(); return; }
      const msg = { t: 'ho-result', id: h.id, ok: r.ok === true, ...(r.reason ? { reason: r.reason } : {}), ...(r.applied ? { applied: r.applied } : {}) };
      const conn = this.conns.get(h.pub);
      const live = Boolean(conn && !conn.destroyed);
      if (live) this.write(conn, msg);
      // kept on disk: sent when the sender is back (also after a restart) and the answer to its ho-query
      this.setResult(h.id, h.pub, msg.ok ? 'applied' : 'not-applied', { ...(msg.reason ? { reason: msg.reason } : {}), ...(msg.applied ? { applied: msg.applied } : {}) });
      if (live) { this.results.get(h.id).sent = true; this.saveResults(); }
      this.handoffsIn.delete(h.id);
      parts.cleanup?.();
      this.emit('change');
    };
    // alive() turns false when the sender gave up meanwhile: the receiver must then not adopt the project
    const alive = () => this.handoffsIn.get(h.id) === h && !h.cancelled;
    this.emit('handoff-data', { device: d, offer: h.offer, parts, done, alive });
  }

  /** v3.230 A chunk of a v2 offer: appended to the part's file (size and sha-256 checked at the end). */
  receiveChunkV2(d, h, m, buf, want) {
    let sink = h.sinks[m.part];
    try {
      if (!sink) sink = h.sinks[m.part] = new HS.ChunkSink(h.files[m.part], want.size, want.sha);
      const r = sink.write(m.seq, buf);
      if (r !== 'ok') return this.dropIn(h, r === 'too-large' ? 'too-large' : 'bad-data');
    } catch (e) { return this.dropIn(h, e && (e.code === 'ENOSPC' || e.code === 'EDQUOT') ? 'disk-full' : 'apply-failed'); }
    h.bytes[m.part] = sink.bytes;
    h.seq[m.part] = sink.seq;
    h.timer?.refresh?.();
    if (!h.sinks.pack?.complete || (h.offer.bundle && !h.sinks.bundle?.complete)) {
      if (this.now() - (h.lastTick || 0) > 250) { h.lastTick = this.now(); this.emit('change'); }
      return;
    }
    const ok = h.sinks.pack.finish() && (!h.offer.bundle || h.sinks.bundle.finish());
    if (!ok) return this.dropIn(h, 'checksum');
    this.beginApply(d, h, { v2: true, packFile: h.files.pack, bundleFile: h.offer.bundle ? h.files.bundle : null, cleanup: () => { for (const f of Object.values(h.files)) fs.rmSync(f, { force: true }); } });
  }
  discardSinks(h) {
    if (!h.sinks) return;
    for (const s of Object.values(h.sinks)) s.discard();
    for (const f of Object.values(h.files)) fs.rmSync(f, { force: true });
    h.sinks = null;
  }

  receiveCommand(conn, d, m) {
    const files = this.incomingFiles.take(d.pub, m.id) || [];
    const task = m.report === true && this.peerHas(d.pub, 'report');
    // v3.48 the answer goes on the device's current connection; a task's status is kept (seen) for task-query
    const send = (status, reason) => {
      const c = this.conns.get(d.pub) || conn;
      if (!c.destroyed) this.write(c, { t: 'cmd-status', id: m.id, status, ...(reason ? { reason } : {}) });
    };
    const reply = (status, reason) => {
      if (task) this.noteTask(m.id, d.pub, m.project, status, reason);
      send(status, reason);
    };
    // v3.48 a refusal before acceptance (not allowed, rate limited, bad text) is never kept: the same id may come again
    if (!C.mayCommand(this.devices, this.secrets, d.pub)) return send('rejected', 'not-allowed');
    // v3.48 idempotent: a task id this device already sent (outbox resend, resync) is answered, never typed twice. A
    // report still owed for it (reports-out, saved before 'delivered') means it was typed, even if tasks-seen was not saved.
    const st = this.seenState(m.id, d.pub);
    if (st) {
      if (this.peerHas(d.pub, 'task-status')) return this.write(conn, this.statusMsg(m.id, d.pub));
      return this.write(conn, { t: 'cmd-status', id: m.id, status: st.state === 'queued' ? 'queued' : st.state === 'rejected' ? 'rejected' : 'delivered', ...(st.state === 'rejected' && st.reason ? { reason: st.reason } : {}) });
    }
    if (!this.limiter.take(d.pub)) return send('rejected', 'rate-limited');
    const s = C.sanitizeCommand(m.text);
    if (!s.ok) return send('rejected', s.reason);
    // main decides (project, engine, busy tab) and answers through reply()
    // v3.99 revive: a task asks that a stopped project be started for it; main honours it for a paired device that is not paused (v3.101)
    this.emit('command', { device: d, id: m.id, project: m.project, text: s.text, reply, report: task, ...(files.length ? { files } : {}), ...(m.ttl && this.peerHas(d.pub, 'task-status') ? { ttl: m.ttl } : {}), ...(m.revive === true && task ? { revive: true } : {}) });
  }

  // --- v3.33 project actions (start / wake / sleep / stop a project's boss tab on another device)

  // --- v3.100 reading a remote project's session (cap 'sess'). The owning side: receiveSessOpen → 'sess-open' (the host
  // finds the transcript and feeds sessPush) → frames at most SESS_FRAMES_PER_SEC → endSess. Nothing here reads a file.

  sessOf(pub) { return [...this.sessOut.values()].filter((s) => s.pub === pub); }
  /** v3.121 may this subscription still be fed? An own office: any project; a paired phone: the HQ session only. */
  maySess(s) {
    return C.maySessions(this.devices, this.secrets, s.pub) || (C.isController(this.devices, this.secrets, s.pub) && (s.project === 'hq' || this.ctl2(s.pub)));
  }
  /** v3.178 did this phone say it speaks 'ctl2' (any-project sessions, project screen, send/answer/stop)? */
  /** v3.181 did this phone say it speaks 'ctl3' (the HQ board rows)? */
  /** did this phone say it speaks 'attach' (file upload frames)? */
  attach(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('attach')); }
  /** v3.210 did this phone say it speaks 'members' (the team picker rows and a session started as a member)? */
  members(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('members')); }
  /** The caps this desktop advertises: 'team' only while team mode is on (old phones see nothing new). */
  helloCaps() {
    const base = this.teamOn() ? [...W.CTL_CAPS, 'team'] : W.CTL_CAPS;
    return this.platform === 'darwin' ? [...base, 'meetings'] : base;   // v3.216: 'meetings' is not part of CTL_CAPS
  }
  /** v3.216 did this phone say it speaks 'meetings' (record, upload, read-only view)? */
  meetingsCap(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('meetings')); }
  /**
   * v3.216 inject (or clear, with null) the Meetings dep. Shape:
   * @typedef {object} MeetingsDep
   * @property {() => Array<object>} list                       meetings:list rows, newest first
   * @property {(mid: string, part: 'analysis' | 'transcript') => (any | null | Promise<any | null>)} readPart   the parsed transcript.json ({ segments }) or analysis.json; null when absent
   * @property {{ begin: Function, data: Function, end: Function, done: Function, sweepIdle?: Function }} uploads   src/meetings/uploads.js
   * @property {(cb: (row: object) => void) => (() => void)} onChanged   subscribe to list changes; returns the unsubscribe function
   * @param {MeetingsDep | null} dep
   */
  setMeetings(dep) {
    try { this.meetUnsub?.(); } catch { /* ignore */ }
    this.meetUnsub = null;
    this.meetings = dep || null;
    if (dep && typeof dep.onChanged === 'function') this.meetUnsub = dep.onChanged((row) => this.meetChanged(row));
  }
  /** Pushes one changed list row to every phone that said 'meetings'. */
  meetChanged(row) {
    const line = W.validateCtl({ t: 'meet-changed', row });
    if (!line) return;
    for (const [pub, c] of this.ctlConns) if (!c.conn.destroyed && this.meetingsCap(pub)) this.write(c.conn, line);
  }
  /** v3.216 the meet-* requests of a phone (cap 'meetings'). Upload data frames are not acked while they succeed. */
  handleMeet(conn, d, m, onInvalid) {
    if (this.platform !== 'darwin' || !this.meetingsCap(d.pub)) return onInvalid();   // Meetings are macOS-only
    const out = (x) => { if (!conn.destroyed) this.write(conn, x); };
    const dep = this.meetings;
    if (m.t === 'meet-list') {
      if (m.items !== undefined) return onInvalid();
      if (!this.queryLimiter.take(d.pub)) return out({ t: 'meet-list', id: m.id, items: [] });
      let items = [];
      try { items = dep ? dep.list() : []; } catch { items = []; }
      return out(W.validateCtl({ t: 'meet-list', id: m.id, items: items.slice(0, W.MEET_LIST_MAX) }));
    }
    if (m.t === 'meet-get') {
      if (!dep) return out({ t: 'meet-part', id: m.id, mid: m.mid, part: m.part, data: {}, last: true });
      Promise.resolve().then(() => dep.readPart(m.mid, m.part)).then((doc) => {
        const page = m.part === 'transcript' ? W.meetPageTranscript(m.mid, m.id, doc && doc.segments, m.cursor) : W.meetPageAnalysis(m.mid, m.id, doc, m.cursor);
        out(W.validateCtl(page));
      }).catch(() => out({ t: 'meet-part', id: m.id, mid: m.mid, part: m.part, data: {}, last: true }));
      return;
    }
    if (m.t === 'meet-part' || m.t === 'meet-changed' || m.t === 'meet-up-ack') return onInvalid();   // desktop → phone only
    const ack = (id, r) => out({ t: 'meet-up-ack', ...(id ? { id } : {}), mid: m.mid, ...(m.chunk ? { chunk: m.chunk } : {}), ok: Boolean(r.ok), ...(r.have !== undefined ? { have: r.have } : {}), ...(r.reason ? { reason: r.reason } : {}) });
    if (!dep || !dep.uploads) return ack(m.id, { ok: false, reason: 'no-meetings' });
    if (m.t === 'meet-up-begin' && !this.queryLimiter.take(d.pub)) return ack(m.id, { ok: false, reason: 'rate-limited' });   // never per data frame
    let r;
    try {
      r = m.t === 'meet-up-begin' ? dep.uploads.begin(d.pub, m) : m.t === 'meet-up-data' ? dep.uploads.data(d.pub, m)
        : m.t === 'meet-up-end' ? dep.uploads.end(d.pub, m) : dep.uploads.done(d.pub, m);
    } catch { r = { ok: false, reason: 'failed' }; }
    if (m.t === 'meet-up-data' && r.ok) return;
    ack(m.id, r || { ok: false, reason: 'failed' });
  }
  /** Did this phone announce 'team' (with ctl2) while team mode is on here? */
  team(pub) { return this.teamOn() && this.ctl2(pub) && Boolean(this.peers.get(pub)?.caps?.includes('team')); }
  /** A project id with ':' is refused (a project's main tab only), except a well-formed `team:<staffId>` for a team phone. */
  colonBlocked(pub, project) { return String(project).includes(':') && !(TW.memberOfProjectId(project) && this.team(pub)); }
  ctl3(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('ctl3')); }
  newSessionOp(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('new-session')); }
  stopOps(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('stop-ops')); }
  ctl2(pub) { return Boolean(this.peers.get(pub)?.caps?.includes('ctl2')); }
  /** A device asks to read one of our projects' sessions: only while it is paired and not paused (v3.101). */
  receiveSessOpen(conn, d, m) {
    if (!this.peerHas(d.pub, 'sess')) return;   // it never said it understands the answer
    const end = (reason) => { if (C.trusted(this.devices, this.secrets, d.pub) && !conn.destroyed) this.write(conn, { t: 'sess-end', id: m.id, reason }); };
    if (!C.maySessions(this.devices, this.secrets, d.pub)) return end('not-allowed');
    const now = this.now();
    const opens = (this.sessOpens.get(d.pub) || []).filter((at) => now - at < 60000);
    this.sessOpens.set(d.pub, opens);
    if (opens.length >= C.SESS_OPENS_PER_MIN) return end('rate-limited');
    opens.push(now);
    const key = `${d.pub}/${m.id}`;
    if (this.sessOut.has(key)) return;
    if (this.colonBlocked(d.pub, m.project)) return end('unknown-project');   // a project's main tab only: never a desk or an extra tab (a team member chat for a 'team' phone)
    if (this.sessOf(d.pub).length >= C.SESS_PER_DEVICE) return end('limit');
    this.sessOut.set(key, { key, pub: d.pub, device: d.name, id: m.id, project: m.project, conn, seq: 0, keptAt: now, queue: [], cool: null });
    this.emit('sess-open', { key, device: d, id: m.id, project: m.project, ...(m.sid ? { sid: m.sid } : {}), refuse: (reason) => this.endSess(key, reason, 'refused') });
    this.emit('change');
  }
  /** Items (already link-safe: chat.js linkItems) for a live subscription: cut into frames and sent in order, at most
   *  SESS_FRAMES_PER_SEC. reset: the view starts over (frames still waiting are dropped). → false when it is not live.
   *  @param {string} key @param {any[]} items @param {{ reset?: boolean, agent?: boolean }} [opts] */
  sessPush(key, items, { reset = false, agent } = {}) {
    const s = this.sessOut.get(key);
    if (!s) return false;
    if (!this.maySess(s)) { this.endSess(key, 'not-allowed', 'revoked'); return false; }
    const frames = C.sessFrames(s.id, s.seq, items, reset, agent === false);
    if (reset) s.queue.length = 0;
    s.seq += frames.length;
    s.queue.push(...frames);
    if (s.queue.length > C.SESS_QUEUE_MAX) { this.endSess(key, 'limit', 'overflow'); return false; }
    this.pumpSess(s);
    return true;
  }
  pumpSess(s) {
    if (s.cool || !s.queue.length || this.sessOut.get(s.key) !== s) return;
    // the permission is read again before every frame: turning it off or removing the device stops the stream at once
    if (!this.maySess(s)) return void this.endSess(s.key, 'not-allowed', 'revoked');
    if (s.conn.destroyed) return void this.endSess(s.key, null, 'offline');
    this.write(s.conn, s.queue.shift());
    s.cool = setTimeout(() => { s.cool = null; this.pumpSess(s); }, this.sessGapMs);
    s.cool.unref?.();
  }
  /** Ends a subscription a device holds here. reason: told to the device (sess-end) when it is still trusted and connected. */
  endSess(key, reason, why) {
    const s = this.sessOut.get(key);
    if (!s) return;
    this.sessOut.delete(key);
    clearTimeout(s.cool);
    s.cool = null;
    s.queue.length = 0;
    if (reason && !s.conn.destroyed && C.trusted(this.devices, this.secrets, s.pub) && this.peerHas(s.pub, 'sess')) this.write(s.conn, { t: 'sess-end', id: s.id, reason });
    this.emit('sess-closed', { key, pub: s.pub, device: s.device, id: s.id, project: s.project, why });
    this.emit('change');
  }
  /** Subscriptions nobody kept for SESS_IDLE_MS, or whose connection is gone, end. */
  sweepSess() {
    const now = this.now();
    for (const s of [...this.sessOut.values()]) {
      if (s.conn.destroyed) this.endSess(s.key, null, 'offline');
      else if (now - s.keptAt >= C.SESS_IDLE_MS) this.endSess(s.key, 'limit', 'idle');
    }
  }
  // the reading side
  /** Asks a device for one of its projects' sessions. → { ok: true, id } | { ok: false, reason } ('no-cap': an older app there). */
  openSess(pub, project, sid) {
    const conn = this.conns.get(pub);
    if (!C.trusted(this.devices, this.secrets, pub)) return { ok: false, reason: 'removed' };
    if (!conn) return { ok: false, reason: 'offline' };
    if (!this.peerHas(pub, 'sess')) return { ok: false, reason: 'no-cap' };   // an unknown message type is never sent to it
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(String(project))) return { ok: false, reason: 'unknown-project' };
    const mine = [...this.sessIn].filter(([, s]) => s.pub === pub);
    while (mine.length >= C.SESS_PER_DEVICE) this.closeSess(mine.shift()[0]);   // the oldest view gives way
    const id = crypto.randomBytes(8).toString('hex');
    this.sessIn.set(id, { pub, project: String(project) });
    this.write(conn, { t: 'sess-open', id, project: String(project), ...(sid && /^[A-Za-z0-9_.:-]{1,64}$/.test(String(sid)) ? { sid: String(sid) } : {}) });   // v3.182 a listed session of that project
    return { ok: true, id };
  }
  keepSess(id) {
    const s = this.sessIn.get(id);
    const conn = s && this.conns.get(s.pub);
    if (conn && this.peerHas(s.pub, 'sess')) this.write(conn, { t: 'sess-keep', id });
  }
  closeSess(id) {
    const s = this.sessIn.get(id);
    if (!s) return;
    this.sessIn.delete(id);
    const conn = this.conns.get(s.pub);
    if (conn && this.peerHas(s.pub, 'sess')) this.write(conn, { t: 'sess-close', id });
  }
  dropSessIn(pub, reason) {
    for (const [id, s] of [...this.sessIn]) if (s.pub === pub) { this.sessIn.delete(id); this.emit('sess-end', { id, pub, project: s.project, reason }); }
  }

  /** A device asks us to act on one of our projects: allowed to manage, rate limited (shared with commands); main acts. */
  receiveProjOp(conn, d, m) {
    if (!this.peerHas(d.pub, 'manage')) return;   // it never said it understands the answer (amendment 1)
    // the answer goes only while it is still trusted: a removed device hears nothing
    const reply = (ok, reason) => { if (C.trusted(this.devices, this.secrets, d.pub) && !conn.destroyed) this.write(conn, { t: 'proj-op-status', id: m.id, ok, ...(reason && !ok ? { reason } : {}) }); };
    if (!C.mayManage(this.devices, this.secrets, d.pub)) return reply(false, 'not-allowed');
    if (!this.limiter.take(d.pub)) return reply(false, 'rate-limited');
    this.emit('proj-op', { device: d, id: m.id, op: m.op, project: m.project, reply });
  }
  /** Asks a device to start / wake / sleep / stop one of its projects. → Promise<{ ok, reason? }> (never rejects). */
  sendProjOp(pub, project, op) {
    const conn = this.conns.get(pub);
    if (!C.PROJ_OPS.includes(op) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(String(project))) return Promise.resolve({ ok: false, reason: 'failed' });
    if (!C.trusted(this.devices, this.secrets, pub)) return Promise.resolve({ ok: false, reason: 'removed' });
    if (!conn) return Promise.resolve({ ok: false, reason: 'offline' });
    if (!this.peerHas(pub, 'manage')) return Promise.resolve({ ok: false, reason: 'no-manage' });
    const id = crypto.randomBytes(8).toString('hex');
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.endProjOp(id, { ok: false, reason: 'timeout' }), this.projOpMs);
      timer.unref?.();
      this.projOps.set(id, { pub, resolve, timer });
      this.write(conn, { t: 'proj-op', id, op, project });
    });
  }
  endProjOp(id, result) {
    const o = this.projOps.get(id);
    if (!o) return;
    this.projOps.delete(id);
    clearTimeout(o.timer);
    o.resolve(result);
  }

  /** Sends a prompt to a remote project's boss tab. Returns the command's local record. */
  /** v3.48 o.hold: a task (report) for a device that is offline is kept in the outbox and sent on its next hello; o.ttl: its queue wait there. */
  sendCommand(pub, project, text, { report = false, ttl = 0, hold = false, projectName = '', revive = false, filesFrom = null } = {}) {
    const conn = this.conns.get(pub);
    const s = C.sanitizeCommand(text);
    const snap = this.remotes.get(pub)?.snap;
    const rec = { id: crypto.randomBytes(8).toString('hex'), pub, project, projectName: C.cleanLine(snap?.projects.find((p) => p.id === project)?.name || projectName || project, 60), firstLine: C.cleanLine(String(text).split('\n')[0], 80), status: 'sent', at: this.now() };
    const office = C.trusted(this.devices, this.secrets, pub) && !C.isController(this.devices, this.secrets, pub);
    if (!s.ok) Object.assign(rec, { status: 'rejected', reason: s.reason });
    else if (C.isController(this.devices, this.secrets, pub)) Object.assign(rec, { status: 'rejected', reason: 'not-allowed' });   // v3.121 a phone is never an office
    else if (!conn && report && hold && office) Object.assign(rec, { status: 'held', reason: 'offline', held: true });
    else if (!conn) Object.assign(rec, { status: 'rejected', reason: report ? 'offline' : 'not-running' });
    else if (report && !this.peerHas(pub, 'report')) Object.assign(rec, { status: 'rejected', reason: 'no-report' });
    if (report) {
      rec.report = true;
      if (filesFrom) rec.filesFrom = filesFrom;   // where this task's files may come from; none: no file is read
      if (revive === true) rec.revive = true;   // v3.99 kept on the record: an outbox resend asks again
      if (rec.status !== 'rejected') Object.assign(rec, { text: s.text, expiresAt: rec.at + this.outboxTtlMs, ...(ttl > 0 ? { ttl: Math.min(ttl, C.TASK_TTL_MAX) } : {}) });
      this.tasks.set(rec.id, rec);
      this.saveTasks();
    }
    if (rec.status === 'sent') this.writeCmd(conn, rec, s.text);
    this.outgoing = [rec, ...this.outgoing].slice(0, 20);
    this.emit('change');
    return rec;
  }

  writeCmd(conn, rec, raw) {
    let text = raw;
    if (rec.report && rec.filesFrom) {   // the files the task names go first, so they are there when it arrives
      const { files, notSent } = TF.collect(raw, rec.filesFrom);
      const able = this.peerHas(rec.pub, 'task-files');
      if (!able) notSent.push(...files.splice(0).map((x) => ({ ref: x.ref, reason: 'the other machine needs an app update' })));
      files.forEach((file, n) => { for (const frame of TF.frames(rec.id, n, file, C.CHUNK)) this.write(conn, frame); });
      rec.files = files.length;
      rec.notSent = notSent;
      text = TF.withNote(raw, notSent, C.MAX_COMMAND);
    }
    this.write(conn, { t: 'cmd', id: rec.id, project: rec.project, text, ...(rec.report ? { report: true } : {}), ...(rec.ttl && this.peerHas(rec.pub, 'task-status') ? { ttl: rec.ttl } : {}),
      ...(rec.revive === true && rec.report && this.peerHas(rec.pub, 'revive') ? { revive: true } : {}) });   // v3.99 never to a peer that did not name the cap
  }

  // --- v3.48 dispatcher: sent-task records, offline outbox, resync, cancel

  loadTasks() {
    const out = new Map();
    let raw = null;
    try { raw = this.tasksFile && JSON.parse(fs.readFileSync(this.tasksFile, 'utf8')); } catch { return out; }
    for (const r of Array.isArray(raw) ? raw : []) {
      if (!r || !C.isHex(r.pub, 32) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(String(r.id)) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(String(r.project)) || !TASK_REC.includes(r.status)) continue;
      const rec = { id: r.id, pub: r.pub, project: r.project, projectName: C.cleanLine(r.projectName, 60) || r.project, firstLine: C.cleanLine(r.firstLine, 80), status: r.status, at: Number(r.at) || 0, report: true,
        expiresAt: Number(r.expiresAt) || 0, ...(r.reason ? { reason: C.cleanLine(r.reason, 40) } : {}), ...(Number(r.ttl) > 0 ? { ttl: Math.min(Number(r.ttl), C.TASK_TTL_MAX) } : {}),
        ...(r.held ? { held: true } : {}), ...(r.revive === true ? { revive: true } : {}), ...(typeof r.filesFrom?.root === 'string' && Array.isArray(r.filesFrom.allow) ? { filesFrom: { root: r.filesFrom.root, allow: r.filesFrom.allow.filter((x) => typeof x === 'string') } } : {}), ...(typeof r.text === 'string' && C.sanitizeCommand(r.text).ok ? { text: C.sanitizeCommand(r.text).text } : {}) };
      // a restart: what was sent or queued is asked about again on the next hello
      // (it reached the wire: an older runner may have typed it, so resync decides: task-query, or lost for an old peer)
      if (rec.status === 'sent' || rec.status === 'queued') rec.status = 'unknown';
      out.set(rec.id, rec);
    }
    return out;
  }
  saveTasks() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const now = this.now();
    const all = [...this.tasks.values()].sort((x, y) => y.at - x.at);
    const keep = all.filter((r) => !TASK_DONE.has(r.status) || now - r.at < 7 * 24 * 3600 * 1000).slice(0, 300);
    this.tasks = new Map(keep.map((r) => [r.id, r]));
    if (!this.tasksFile) return;
    try {
      fs.mkdirSync(path.dirname(this.tasksFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${this.tasksFile}.tmp`, JSON.stringify(keep.map(({ why: _w, ...r }) => r)), { mode: 0o600 });
      renameRetry(`${this.tasksFile}.tmp`, this.tasksFile);
    } catch { /* best effort */ }
  }
  /** A sent task's record (status, why it waits), or null. */
  sentTask(id) { return this.tasks.get(id) || null; }
  /** Sends what waits in the outbox to devices that said hello (oldest first, paced); expires what waited too long. */
  pumpOutbox() {
    const now = this.now();
    let changed = false;
    for (const r of [...this.tasks.values()].sort((x, y) => x.at - y.at)) {
      if (r.status !== 'held' && r.status !== 'unknown') continue;
      if (r.expiresAt && now > r.expiresAt) { r.status = 'expired'; delete r.text; changed = true; continue; }   // outbox TTL
      if (r.status !== 'held') continue;
      if (!C.trusted(this.devices, this.secrets, r.pub)) { Object.assign(r, { status: 'rejected', reason: 'removed' }); delete r.text; changed = true; continue; }
      const conn = this.conns.get(r.pub);
      if (!conn || !this.peers.has(r.pub)) continue;   // no hello yet on this connection
      if (!this.peerHas(r.pub, 'report')) { Object.assign(r, { status: 'rejected', reason: 'no-report' }); delete r.text; changed = true; continue; }
      if (!r.text) { Object.assign(r, { status: 'lost' }); changed = true; continue; }
      if (!this.sendLimiter.take(r.pub)) { if (r.reason !== 'paced') { r.reason = 'paced'; changed = true; } continue; }
      Object.assign(r, { status: 'sent', held: true });
      delete r.reason;
      this.writeCmd(conn, r, r.text);
      changed = true;
    }
    if (changed) { this.saveTasks(); this.emit('change'); }
  }
  /** On a device's hello: asks about every open task sent there (cap task-status); an older peer: unknown → lost. */
  resync(pub, conn) {
    const open = [...this.tasks.values()].filter((r) => r.pub === pub && ['sent', 'queued', 'delivered', 'running', 'needs-approval', 'unknown'].includes(r.status));
    if (!this.peerHas(pub, 'task-status')) {
      let changed = false;
      // no repeat check there: a task that reached it may have been typed meanwhile, so it is never sent again
      for (const r of open) if (r.status === 'unknown') { Object.assign(r, { status: 'lost', reason: 'unknown' }); delete r.text; changed = true; }
      if (changed) this.saveTasks();
      return;
    }
    for (let i = 0; i < open.length; i += 50) this.write(conn, { t: 'task-query', ids: open.slice(i, i + 50).map((r) => r.id) });
  }
  onTaskStatus(d, m) {
    const r = this.tasks.get(m.id);
    if (!r || r.pub !== d.pub || TASK_DONE.has(r.status) || !this.peerHas(d.pub, 'task-status')) return;
    if (m.state === 'unknown') {
      // the runner never saw it, or lost its queue in a restart: sent again while the text is still here, else lost
      if (r.text && r.expiresAt > this.now()) { Object.assign(r, { status: 'held', reason: 'resend' }); this.saveTasks(); this.pumpOutbox(); } else { Object.assign(r, { status: 'lost', reason: 'unknown' }); delete r.text; }
    } else if (m.state === 'reported') {
      if (r.status !== 'reported') { r.status = 'delivered'; delete r.text; }   // its cmd-report comes on this connection
    } else {
      r.status = m.state;
      if (m.reason) r.reason = m.reason; else delete r.reason;
      if (m.why) r.why = { state: m.why.state, pos: m.why.pos, len: m.why.len, expiresAt: this.now() + m.why.expiresIn }; else delete r.why;
      if (m.state !== 'queued') delete r.text;
    }
    this.saveTasksSoon();
  }
  /** v3.48 a burst of task-status (a resync) is one write of tasks-out and one 'change'. */
  saveTasksSoon() {
    if (!this.saveTimer) {
      this.saveTimer = setTimeout(() => this.flushTasks(), 250);
      this.saveTimer.unref?.();
    }
    if (!this.changeSoon) { this.changeSoon = true; setImmediate(() => { this.changeSoon = false; if (!this.destroyed) this.emit('change'); }); }
  }
  flushTasks() { if (this.saveTimer) this.saveTasks(); }
  /** Cancel of a task this device sent: a held one ends here; a queued one there is asked to leave its queue (cap task-status). */
  cancelTask(id) {
    const r = this.tasks.get(id);
    if (!r) return { ok: false, reason: 'unknown' };
    if (r.status === 'held') { Object.assign(r, { status: 'rejected', reason: 'cancelled' }); delete r.text; this.saveTasks(); this.emit('change'); return { ok: true }; }
    if (r.status !== 'sent' && r.status !== 'queued') return { ok: false, reason: 'not-queued' };
    const conn = this.conns.get(r.pub);
    if (!conn) return { ok: false, reason: 'offline' };
    if (!this.peerHas(r.pub, 'task-status')) return { ok: false, reason: 'no-cap' };
    this.write(conn, { t: 'task-cancel', id });
    return { ok: true, pending: true };
  }

  // --- v3.48 runner: the status of tasks devices sent here

  loadSeen() {
    const out = new Map();
    let raw = null;
    try { raw = this.seenFile && JSON.parse(fs.readFileSync(this.seenFile, 'utf8')); } catch { return out; }
    for (const [id, s] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      // the queue is memory only: a task still queued at the restart is forgotten, so the dispatcher sends it again
      if (s && C.isHex(s.pub, 32) && C.TASK_STATES.includes(s.state) && s.state !== 'queued' && /^[A-Za-z0-9_.:-]{1,64}$/.test(id)) out.set(id, { pub: s.pub, project: String(s.project || ''), state: s.state, at: Number(s.at) || 0, ...(s.reason && C.REASONS.includes(s.reason) ? { reason: s.reason } : {}) });
    }
    return out;
  }
  saveSeen() {
    // newest 200 per device; a task still queued or typed (owes its report) is never evicted while young, so another
    // device's traffic can never push it out (a repeat of it would be typed again)
    const per = new Map();
    const keep = [...this.seen].sort((x, y) => y[1].at - x[1].at).filter(([, s]) => {
      const n = per.get(s.pub) || 0;
      const open = SEEN_OPEN.includes(s.state) && this.now() - s.at < OWED_MS;
      if (!open && n >= SEEN_PER_DEVICE) return false;
      per.set(s.pub, n + 1);
      return true;
    });
    this.seen = new Map(keep);
    if (!this.seenFile) return;
    try {
      fs.mkdirSync(path.dirname(this.seenFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${this.seenFile}.tmp`, JSON.stringify(Object.fromEntries(keep.map(([id, s]) => [id, { pub: s.pub, project: s.project, state: s.state, at: s.at, ...(s.reason ? { reason: s.reason } : {}) }]))), { mode: 0o600 });
      renameRetry(`${this.seenFile}.tmp`, this.seenFile);
    } catch (e) { this.log('tasks-seen not saved:', e?.code || e?.message || e); }
  }
  noteTask(id, pub, project, status, reason) {
    const prev = this.seen.get(id);
    const state = status === 'queued' || status === 'delivered' || status === 'rejected' ? status : prev?.state || 'delivered';
    this.seen.set(id, { pub, project, state, at: prev?.at || this.now(), ...(reason ? { reason } : {}) });
    this.saveSeen();
  }
  /** What this runner knows of a task that device sent: tasks-seen, or a report owed / kept for it (it was typed). */
  seenState(id, pub) {
    const s = this.seen.get(id);
    const own = s && s.pub === pub ? s : null;
    const owed = this.reportsOut.get(id);
    if (owed && owed.pub === pub && (!own || own.state === 'queued' || own.state === 'unknown')) return { pub, state: owed.report ? 'reported' : 'delivered' };
    return own;
  }
  statusMsg(id, pub) {
    const s = this.seenState(id, pub);
    if (!s) return { t: 'task-status', id, state: 'unknown' };
    const why = s.state === 'queued' && s.why ? { why: { state: s.why.state, pos: s.why.pos, len: s.why.len, expiresIn: Math.max(0, Math.min(C.TASK_TTL_MAX, Math.round(s.why.expiresAt - this.now()))) } } : {};
    return { t: 'task-status', id, state: s.state, ...(s.reason && s.state === 'rejected' ? { reason: s.reason } : {}), ...why };
  }
  /** The host tells a task's live state here (queued + why, delivered, running, needs-approval): sent to its device on change (≤1 per 5 s). */
  taskState(id, state, why = null) {
    const s = this.seen.get(id);
    if (!s || !C.TASK_STATES.includes(state) || s.state === 'reported' || s.state === 'rejected') return;
    const persist = s.state !== state;
    s.state = state;
    if (why) s.why = { ...why, expiresAt: this.now() + why.expiresIn }; else delete s.why;
    if (persist) this.saveSeen();
    const conn = this.conns.get(s.pub);
    if (!conn || !this.peerHas(s.pub, 'task-status')) return;
    const sig = JSON.stringify([state, why && [why.state, why.pos, why.len]]);
    const last = this.statusSent.get(id);
    if (last && last.sig === sig && last.conn === conn) return;
    if (last && !persist && last.conn === conn && this.now() - last.at < 5000) return;
    this.statusSent.set(id, { sig, at: this.now(), conn });
    this.write(conn, this.statusMsg(id, s.pub));
  }
  /** Open tasks devices sent here that were typed and still owe a report → [{ id, project }] (the host derives running/needs-approval). */
  typedTasks() { return [...this.seen].filter(([, s]) => ['delivered', 'running', 'needs-approval'].includes(s.state) && this.now() - s.at < OWED_MS).map(([id, s]) => ({ id, project: s.project })); }

  // --- v3.35 reports of dispatched tasks (this device ran them)

  loadReports() {
    const out = new Map();
    let raw = null;
    try { raw = this.reportsFile && JSON.parse(fs.readFileSync(this.reportsFile, 'utf8')); } catch { return out; }
    for (const [id, r] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (r && typeof r.pub === 'string' && (r.report === null || C.cleanReport(r.report, true))) out.set(id, { pub: r.pub, report: r.report && C.cleanReport(r.report, true), sent: r.sent === true, at: Number(r.at) || 0, ...(typeof r.project === 'string' ? { project: r.project } : {}) });
    }
    return out;
  }
  saveReports() {
    const keep = [...this.reportsOut].sort((x, y) => y[1].at - x[1].at).slice(0, 50);
    this.reportsOut = new Map(keep);
    if (!this.reportsFile) return;
    try {
      fs.mkdirSync(path.dirname(this.reportsFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.reportsFile, JSON.stringify(Object.fromEntries(keep.map(([id, r]) => [id, { pub: r.pub, report: r.report, sent: r.sent, at: r.at, ...(r.project ? { project: r.project } : {}) }]))), { mode: 0o600 });
    } catch (e) { this.log('reports-out not saved:', e?.code || e?.message || e); }
  }
  /** A task from that device was typed with report: its report is owed to it. */
  expectReport(id, pub, project = '') { this.reportsOut.set(id, { pub, report: null, sent: false, at: this.now(), ...(project ? { project } : {}) }); this.saveReports(); }
  /** The task was refused after expectReport (not typed): nothing is owed. */
  dropReport(id) { const r = this.reportsOut.get(id); if (r && r.report === null) { this.reportsOut.delete(id); this.saveReports(); } }
  owesReport(id) { const r = this.reportsOut.get(id); return Boolean(r && r.report === null); }
  /** v3.46 depth 1: a task from a paired device was typed into this project and its report is still owed. */
  /** A device task still owes a report for this project only while young: the 4 h queue TTL + 30 min slack (reports-out persists, a lost one must not refuse 'depth' forever). */
  owesReportFor(project) { return [...this.reportsOut.values()].some((r) => r.report === null && r.project === project && this.now() - r.at < OWED_MS); }
  /** The report of a task that device dispatched: sent now when it is connected, else on its next hello. */
  sendReport(id, report) {
    const r = this.reportsOut.get(id);
    const clean = C.cleanReport(report, true);   // v3.48 kept with the larger limits; each peer gets what its caps allow (flushReports)
    if (!r || r.report || !clean || !C.trusted(this.devices, this.secrets, r.pub)) return false;
    const s = this.seen.get(id);
    if (s && s.pub === r.pub) { s.state = 'reported'; delete s.why; this.saveSeen(); }
    Object.assign(r, { report: clean, at: this.now() });
    const conn = this.conns.get(r.pub);
    if (conn) this.flushReports(r.pub, conn);
    this.saveReports();
    return true;
  }
  flushReports(pub, conn) {
    if (!this.peerHas(pub, 'report') || !C.trusted(this.devices, this.secrets, pub)) return;
    // `sent` turns true only on the dispatcher's cmd-report-ack: until then each new connection (hello) resends it
    for (const [id, r] of this.reportsOut) if (r.pub === pub && r.report && !r.sent && r.wroteOn !== conn && !conn.destroyed) {
      const fit = C.fitReport(r.report, this.peerHas(pub, 'report2'), id);
      if (fit) this.write(conn, { t: 'cmd-report', id, ...fit });
      r.wroteOn = conn;   // not persisted: once per connection
    }
  }

  // --- v3.121 phone controllers (cap 'ctl'): read the controller view, type HQ turns, read reports and the HQ
  // session. Nothing else: every other message from a controller is dropped, and isController is checked each time.

  ctlSession(conn, device, why) {
    if (!C.isController(this.devices, this.secrets, device.pub)) return void conn.destroy();   // before any hello or view
    const old = this.ctlConns.get(device.pub);
    if (old && old.conn !== conn) old.conn.destroy();
    const c = { conn, sentJson: '', statuses: new Map() };
    this.ctlConns.set(device.pub, c);
    let invalid = 0;
    if (why !== 'paired') this.reader(conn, (raw) => this.handleCtl(conn, device, raw, () => { if (++invalid > 20) conn.destroy(); }));
    const beat = setInterval(() => this.write(conn, { t: 'ping' }), this.heartbeatMs);
    beat.unref?.();
    const silence = setTimeout(() => conn.destroy(), this.heartbeatMs * C.HEARTBEAT_MISSES);
    silence.unref?.();
    conn.on('data', () => silence.refresh());
    conn.on('close', () => {
      clearInterval(beat);
      clearTimeout(silence);
      for (const s of [...this.sessOut.values()]) if (s.conn === conn) this.endSess(s.key, null, 'offline');
      if (this.ctlConns.get(device.pub) === c) { this.ctlConns.delete(device.pub); this.peers.delete(device.pub); this.emit('push-drop', device.pub); }
      this.emit('change');
    });
    this.write(conn, { t: 'hello', v: C.PROTOCOL, name: this.name, ...(this.appVersion ? { app: this.appVersion } : {}), caps: this.helloCaps() });
    this.capsSentKey = this.helloCaps().join(',');
    this.flushCtl();
    this.emit('change');
  }
  handleCtl(conn, device, raw, onInvalid = () => {}) {
    if (!C.isController(this.devices, this.secrets, device.pub)) return conn.destroy();   // forgotten or unsealed: at once
    const d = this.devices.find((x) => x.pub === device.pub) || device;
    if (raw?.t === 'ping') return;
    if (raw?.t === 'push-token' || raw?.t === 'push-off' || raw?.t === 'app-state') { const pm = W.validatePush(raw); return pm ? void this.emit('push', d.pub, pm) : onInvalid(); }   // phone push: the host decides (src/phone-push.js)
    if (raw?.t === 'hello') {   // only the caps a phone may have count: 'ctl' and 'sess' (it then gets sess-end)
      const caps = Array.isArray(raw.caps) ? raw.caps.filter((c) => W.CTL_CAPS.includes(c) || c === 'team' || c === 'meetings') : [];
      const again = this.peers.has(d.pub);
      this.peers.set(d.pub, { v: Number(raw.v) || 0, app: '', caps });
      // v3.180: a repeat hello on the same connection is the phone's Office refresh: send the current view again (own 2 s pace, not queryLimiter)
      this.flushDevOut(d.pub);
      const cc = this.ctlConns.get(d.pub);
      if (again && cc && (cc.refreshAt === undefined || this.now() - cc.refreshAt >= 2000)) { cc.refreshAt = this.now(); cc.sentJson = ''; this.flushCtl(); if (this.ctl2(d.pub)) this.write(conn, { t: 'ctl-accounts-state', at: this.now(), accounts: this.accountRows || [] }); return; }
      if (cc && this.ctl2(d.pub)) this.write(conn, { t: 'ctl-away-state', on: this.awayOn, at: this.now() });
      this.flushCtlAsks();   // a ctl2 phone that has just said hello gets the asks that are open now
      if (cc && this.ctl2(d.pub)) this.write(conn, { t: 'ctl-accounts-state', at: this.now(), accounts: this.accountRows || [] });   // quota numbers, no secrets
      if (cc && this.ctl2(d.pub)) this.write(conn, { t: 'ctl-vpn-state', at: this.now(), reqs: this.vpnAsks || [] });   // always, even empty: a reconnecting phone drops stale requests
      return;
    }
    if (raw?.t === 'sess-open' || raw?.t === 'sess-keep' || raw?.t === 'sess-close' || raw?.t === 'sess-older') {
      const m = C.validateMessage(raw);
      if (!m) return onInvalid();
      if (m.t === 'sess-older') return this.ctlSessOlder(conn, d, m);
      if (m.t === 'sess-open') return this.ctlSessOpen(conn, d, m);
      const s = this.sessOut.get(`${d.pub}/${m.id}`);
      if (!s) return;
      if (m.t === 'sess-keep') s.keptAt = this.now(); else this.endSess(s.key, null, 'closed');
      return;
    }
    const m = W.validateCtl(raw);
    if (!m) return onInvalid();
    if (m.t === 'ctl-hq') {
      const send = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-hq-status', id: m.id, status, ...(reason ? { reason } : {}) }); };
      if (!this.limiter.take(d.pub)) return send('rejected', 'rate-limited');
      const s = C.sanitizeCommand(m.text);
      if (!s.ok) return send('rejected', s.reason);
      if (!this.listenerCount('ctl-hq')) return send('rejected', 'no-hq');
      this.emit('ctl-hq', { device: d, id: m.id, text: s.text, reply: send, late: (reason) => send('rejected', W.CTL_ACK_REASONS.includes(reason) ? reason : 'failed') });
    } else if (m.t === 'ctl-reports' && !m.reports) {
      const reply = (reports) => { const line = W.validateCtl({ t: 'ctl-reports', id: m.id, reports: (reports || []).slice(0, m.limit) }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.queryLimiter.take(d.pub)) return reply([]);
      if (!this.listenerCount('ctl-reports')) return reply([]);
      this.emit('ctl-reports', { device: d, id: m.id, limit: m.limit, reply });
    } else if (m.t === 'ctl-board' && !m.items) {   // v3.181 cap 'ctl3'
      if (!this.ctl3(d.pub)) return onInvalid();
      const reply = (items, limited = false) => { const line = W.validateCtl({ t: 'ctl-board', id: m.id, items: (items || []).slice(0, m.limit), ...(limited ? { limited: true } : {}) }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.queryLimiter.take(d.pub)) return reply([], true);   // limited: true tells the phone to keep its list
      if (!this.listenerCount('ctl-board')) return reply([]);
      this.emit('ctl-board', { device: d, id: m.id, limit: m.limit, reply });
    } else if (m.t === 'ctl-stop-task' || m.t === 'ctl-stop-all') {   // cap 'stop-ops' (needs 'ctl2'): stop one task / every task of one project
      if (!this.ctl2(d.pub) || !this.stopOps(d.pub)) return onInvalid();
      const op = m.t.slice(4);
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op, status, ...(reason ? { reason } : {}) }); };
      if (m.project.includes(':')) return ack('rejected', 'unknown-project');
      if (!this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');
      if (!this.listenerCount('ctl-op')) return ack('rejected', 'failed');
      this.emit('ctl-op', { device: d, op, id: m.id, project: m.project, ...(m.task ? { task: m.task } : {}), reply: (r) => (r === 'ok' ? ack('done') : ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed')) });
    } else if (m.t === 'ctl-new-session') {   // cap 'new-session' (needs 'ctl2'): a new empty session tab in one project
      if (!this.ctl2(d.pub) || !this.newSessionOp(d.pub)) return onInvalid();
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op: 'new-session', status, ...(reason ? { reason } : {}) }); };
      if (m.project.includes(':')) return ack('rejected', 'unknown-project');
      if (!this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');
      if (!this.listenerCount('ctl-op')) return ack('rejected', 'failed');
      this.emit('ctl-op', { device: d, op: 'new-session', id: m.id, project: m.project, reply: (r) => (r === 'ok' ? ack('done') : ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed')) });
    } else if (m.t === 'ctl-machines' && !m.machines) {   // cap 'machines' (needs 'ctl2')
      const reply = (machines) => { const line = W.validateCtl({ t: 'ctl-machines', id: m.id, machines: machines || [] }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.ctl2(d.pub)) return onInvalid();
      if (!this.queryLimiter.take(d.pub) || !this.listenerCount('ctl-machines')) return;   // no answer: the phone keeps its list
      this.emit('ctl-machines', { device: d, reply });
    } else if (m.t === 'ctl-machine-send') {
      if (!this.ctl2(d.pub)) return onInvalid();
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op: 'machine-send', status, ...(reason ? { reason } : {}) }); };
      if (!this.limiter.take(d.pub)) return ack('rejected', 'rate-limited');
      const s = C.sanitizeCommand(m.text);
      if (!s.ok) return ack('rejected', W.CTL_ACK_REASONS.includes(s.reason) ? s.reason : 'failed');
      if (!this.listenerCount('ctl-machine-send')) return ack('rejected', 'failed');
      this.emit('ctl-machine-send', { device: d, machine: m.machine, project: m.project, text: s.text, reply: (r) => (r?.status && r.status !== 'rejected' ? ack(r.status === 'queued' ? 'queued' : 'done') : ack('rejected', W.CTL_ACK_REASONS.includes(r?.reason) ? r.reason : 'failed')) });
    } else if (m.t === 'ctl-team' && !m.members) {   // cap 'team'
      if (!this.team(d.pub)) return onInvalid();
      const reply = (members) => { const line = W.validateCtl({ t: 'ctl-team', id: m.id, members: members || [] }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.queryLimiter.take(d.pub) || !this.listenerCount('ctl-team')) return reply([]);
      this.emit('ctl-team', { device: d, id: m.id, reply });
    } else if (m.t === 'ctl-avatar' && m.data == null && m.error == null) {   // cap 'team': one photo by sha
      if (!this.team(d.pub)) return onInvalid();
      const reply = (data) => { const line = W.validateCtl({ t: 'ctl-avatar', id: m.id, hash: m.hash, ...(data ? { data } : { error: 'not-found' }) }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.queryLimiter.take(d.pub) || !this.listenerCount('ctl-avatar')) return reply(null);
      this.emit('ctl-avatar', { device: d, id: m.id, hash: m.hash, reply });
    } else if (m.t === 'ctl-members' && !m.members) {   // v3.210 cap 'members'
      if (!this.ctl2(d.pub) || !this.members(d.pub)) return onInvalid();
      const reply = (members) => { const line = W.validateCtl({ t: 'ctl-members', id: m.id, project: m.project, members: members || [] }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.queryLimiter.take(d.pub) || !this.listenerCount('ctl-members')) return reply([]);
      this.emit('ctl-members', { device: d, id: m.id, project: m.project, reply });
    } else if (m.t === 'ctl-send' || m.t === 'ctl-answer' || m.t === 'ctl-stop' || m.t === 'ctl-close' || m.t === 'ctl-retry') {   // v3.178 cap 'ctl2': a phone drives any project
      if (!this.ctl2(d.pub)) return onInvalid();
      const op = m.t.slice(4);
      const ack = (status, reason, waiting) => this.toDevice(d.pub, { t: 'ctl-ack', id: m.id, op, status, ...(reason ? { reason } : {}), ...(waiting ? { waiting: true } : {}) }, conn);   // by device, not by this connection: a late ack must survive a reconnect
      if (m.t !== 'ctl-retry' && m.project.includes(':') && m.t !== 'ctl-answer' && this.colonBlocked(d.pub, m.project)) return ack('rejected', 'unknown-project');
      if (!this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');   // 16 burst, one per 2 s after
      let arg = null;
      if (m.t === 'ctl-close') {
        if (!this.peerHas(d.pub, 'sess-close-op')) return onInvalid();
        arg = { sid: m.sid };
      } else if (m.t === 'ctl-send') {
        const s = C.sanitizeCommand(m.text);
        if (!s.ok) return ack('rejected', W.CTL_ACK_REASONS.includes(s.reason) ? s.reason : 'failed');
        if (m.attachments !== undefined && !this.attach(d.pub)) return ack('rejected', 'bad-attachment');
        if (m.voice === true && !this.peers.get(d.pub)?.caps?.includes('voice')) this.log?.('ctl-send voice honored although the peer has no voice cap on record (stale peers entry or older phone build)');
        arg = { text: s.text, ...(m.fresh === true ? { fresh: true } : {}), ...(m.member && m.fresh === true && this.members(d.pub) ? { member: m.member } : {}), ...(m.sid ? { sid: m.sid } : {}), ...(m.voice === true ? { voice: true, ...(m.vturn ? { vturn: m.vturn } : {}), voiceSay: (p) => { const cc = this.ctlConns.get(d.pub); const route = cc && !cc.conn.destroyed ? 'live' : !cc && conn && !conn.destroyed ? 'via' : 'buffered'; this.toDevice(d.pub, { t: 'ctl-voice', project: m.project, say: p.say, text: p.text, ...(m.vturn ? { turn: m.vturn } : {}) }, conn); return route; } } : {}), ...(m.attachments !== undefined ? { attachments: m.attachments } : {}) };
      } else if (m.t === 'ctl-answer') arg = { askId: m.askId, answer: m.answer };
      if (!this.listenerCount('ctl-op')) return ack('rejected', 'failed');
      // the host replies 'ok' or a refusal reason; send is only queued into the session, answer and stop are done
      this.emit('ctl-op', { device: d, op, id: m.id, project: m.t === 'ctl-retry' ? m.task : m.project, ...arg, late: (reason) => ack('rejected', W.CTL_ACK_REASONS.includes(reason) ? reason : 'failed'), delivered: () => ack('done'), reply: (r) => (r === 'queued' ? ack('queued', undefined, true) : r === 'ok' ? ack(op === 'send' ? 'queued' : 'done') : ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed')) });
    } else if (m.t.startsWith('meet-')) {   // v3.216 cap 'meetings'
      this.handleMeet(conn, d, m, onInvalid);
    } else if (m.t === 'ctl-attach-begin' || m.t === 'ctl-attach-chunk' || m.t === 'ctl-attach-end' || m.t === 'ctl-attach-cancel') {   // cap 'attach'
      if (!this.ctl2(d.pub) || !this.attach(d.pub)) return onInvalid();
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op: 'attach', status, ...(reason ? { reason } : {}) }); };
      if (m.t === 'ctl-attach-begin' && !this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');
      if (!this.listenerCount('ctl-attach')) return ack('rejected', 'failed');
      // chunks are not acked while they succeed (the phone counts what it wrote); a refusal ends the upload
      this.emit('ctl-attach', { device: d, msg: m, reply: (r) => { if (r !== 'ok') ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed'); else if (m.t !== 'ctl-attach-chunk') ack('done'); } });
    } else if (m.t === 'ctl-vpn-code') {   // cap 'ctl2': the code for a VPN request; never logged, stored or echoed
      if (!this.ctl2(d.pub)) return onInvalid();
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op: 'vpn-code', status, ...(reason ? { reason } : {}) }); };
      if (!this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');
      if (!this.listenerCount('ctl-vpn-code')) return ack('rejected', 'failed');
      this.emit('ctl-vpn-code', { device: d, req: m.req, code: m.code, reply: (r) => (r === 'ok' ? ack('done') : ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed')) });
    } else if (m.t === 'ctl-vpn-cancel') {   // cap 'ctl2': the phone dismisses a VPN request
      if (!this.ctl2(d.pub)) return onInvalid();
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op: 'vpn-cancel', status, ...(reason ? { reason } : {}) }); };
      if (!this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');
      if (!this.listenerCount('ctl-vpn-cancel')) return ack('rejected', 'failed');
      this.emit('ctl-vpn-cancel', { device: d, req: m.req, reply: (r) => (r === 'ok' ? ack('done') : ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed')) });
    } else if (m.t === 'ctl-away') {   // cap 'ctl2', paired controller channel only (ctlSession checked isController before any message)
      if (!this.ctl2(d.pub)) return onInvalid();
      const ack = (status, reason) => { if (!conn.destroyed) this.write(conn, { t: 'ctl-ack', id: m.id, op: 'away', status, ...(reason ? { reason } : {}) }); };
      if (!this.queryLimiter.take(d.pub)) return ack('rejected', 'rate-limited');
      if (!this.listenerCount('ctl-away')) return ack('rejected', 'failed');
      this.emit('ctl-away', { device: d, authed: true, on: m.on, reply: (r) => (r === 'ok' ? ack('done') : ack('rejected', W.CTL_ACK_REASONS.includes(r) ? r : 'failed')) });
    } else if (m.t === 'ctl-proj' && !m.proj && !m.error) {   // v3.178 cap 'ctl2': the project screen
      if (!this.ctl2(d.pub)) return onInvalid();
      const reply = (extra) => { const line = W.validateCtl({ t: 'ctl-proj', id: m.id, project: m.project, ...extra }); if (line && !conn.destroyed) this.write(conn, line); };
      if (!this.queryLimiter.take(d.pub)) return reply({ error: 'rate-limited' });
      const row = this.ctlView()?.projects.find((p) => p.id === m.project);
      if (!row) return reply({ error: 'unknown-project' });
      if (row.engine !== 'claude') return reply({ error: 'engine' });
      if (!this.listenerCount('ctl-proj')) return reply({ proj: { ...row, sessions: [] } });
      this.emit('ctl-proj', { device: d, id: m.id, project: m.project, sleeping: this.peerHas(d.pub, 'sleep'), workersToday: this.peerHas(d.pub, 'workers-today'), workersClosed: this.peerHas(d.pub, 'workers-closed'), closedRows: this.peerHas(d.pub, 'closed-rows'), reply: (sessions, pending, closedCount) => reply({ proj: { ...row, sessions: sessions || [], ...(pending?.length ? { pending } : {}), ...(Number.isInteger(closedCount) ? { closedCount } : {}) }, ...(Number.isInteger(closedCount) ? { closedCount } : {}) }) });
    } else onInvalid();   // ctl-view, ctl-event, ctl-hq-status and answers only go to the phone
  }
  /** A controller reads the HQ session only (project 'hq'), with the same limits as a device reading a session. */
  /** v3.207 (cap 'sess-older') a phone asks for one page of older messages of a session it has open: the host reads it
   *  (emit 'sess-older'), the page goes back in sess-older-items frames. At most SESS_OLDER_PER_MIN requests a minute. */
  ctlSessOlder(conn, d, m) {
    // frames go out one per sessGapMs like a backfill, so a big page does not flood the link
    const reply = (frames) => {
      const next = () => { const f = frames.shift(); if (f && !conn.destroyed) this.write(conn, f); if (frames.length && !conn.destroyed) setTimeout(next, this.sessGapMs).unref?.(); };
      next();
    };
    const refuse = (reason) => reply([C.sessOlderRefused(m.id, m.rid, reason)]);
    const s = this.sessOut.get(`${d.pub}/${m.id}`);
    if (!s) return refuse('unknown-session');
    const now = this.now();
    const hits = (this.sessOlders.get(d.pub) || []).filter((at) => now - at < 60000);
    this.sessOlders.set(d.pub, hits);
    if (hits.length >= 20) return refuse('rate-limited');
    hits.push(now);
    s.keptAt = now;
    this.emit('sess-older', { key: s.key, device: d, id: m.id, project: s.project, ...(m.head !== undefined ? { head: m.head } : {}), ...(m.before ? { before: m.before } : {}),
      reply: (res) => (res && Array.isArray(res.items) ? reply(C.sessOlderFrames(m.id, m.rid, res.items, res.head, res.done)) : refuse(res?.reason)) });
  }
  ctlSessOpen(conn, d, m) {
    const end = (reason) => { if (!conn.destroyed) this.write(conn, { t: 'sess-end', id: m.id, reason }); };
    const ctl2 = this.ctl2(d.pub);
    if (m.project !== 'hq' && !ctl2) return end('not-allowed');   // an older phone reads the HQ only
    if (m.sid && !ctl2) return end('not-allowed');
    if (m.agent && (!ctl2 || m.project === 'hq')) return end('not-allowed');   // cap 'sess-agent': a worker's own transcript, controllers only
    if (this.colonBlocked(d.pub, m.project)) return end('unknown-project');
    const now = this.now();
    const opens = (this.sessOpens.get(d.pub) || []).filter((at) => now - at < 60000);
    this.sessOpens.set(d.pub, opens);
    if (opens.length >= C.SESS_OPENS_PER_MIN) return end('rate-limited');
    opens.push(now);
    const key = `${d.pub}/${m.id}`;
    if (this.sessOut.has(key)) return;
    if (this.sessOf(d.pub).length >= (ctl2 ? C.SESS_PER_CONTROLLER : C.SESS_PER_DEVICE)) return end('limit');
    this.sessOut.set(key, { key, pub: d.pub, device: d.name, id: m.id, project: m.project, ...(m.sid ? { sid: m.sid } : {}), ...(m.agent ? { agent: m.agent } : {}), conn, seq: 0, keptAt: now, queue: [], cool: null });
    this.emit('sess-open', { key, device: d, id: m.id, project: m.project, ...(m.sid ? { sid: m.sid } : {}), ...(m.agent ? { agent: m.agent } : {}), controller: true, refuse: (reason) => this.endSess(key, reason, 'refused') });
    this.emit('change');
  }
  /** The host tells Away mode's state; every phone controller gets it at once (and with its next hello). */
  setAway(on) {
    on = !!on;
    if (on === this.awayOn) return;
    this.awayOn = on;
    for (const c of this.ctlConns.values()) this.write(c.conn, { t: 'ctl-away-state', on, at: this.now() });
  }
  /**
   * Team mode flipped while a phone is connected: it only reads caps from a hello, so send each controller a fresh hello
   * with the current caps (a phone that re-announces its own hello on it then gets 'team' served at once).
   */
  refreshCaps() {
    const key = this.helloCaps().join(',');
    if (this.capsSentKey === undefined || key === this.capsSentKey) return;   // never said hello, or nothing changed
    this.capsSentKey = key;
    for (const c of this.ctlConns.values()) if (!c.conn.destroyed) this.write(c.conn, { t: 'hello', v: C.PROTOCOL, name: this.name, ...(this.appVersion ? { app: this.appVersion } : {}), caps: this.helloCaps() });
  }
  /** The host tells the team list changed: every phone with cap 'team' (while team mode is on) gets a bare nudge and asks ctl-team again. */
  setTeamChanged() {
    this.refreshCaps();   // team mode may have flipped: a connected phone learns the new caps first
    const line = W.validateCtl({ t: 'ctl-team-changed', at: this.now() });
    if (!line) return;
    for (const [pub, c] of this.ctlConns) if (this.team(pub) && !c.conn.destroyed) this.write(c.conn, line);
  }
  /** The host tells each account's quota (rows from src/phone-accounts.js); ctl2 phones get the whole list on every change. */
  setAccounts(rows) {
    const v = W.validateCtl({ t: 'ctl-accounts-state', at: 0, accounts: Array.isArray(rows) ? rows.filter((r) => W.validateCtl({ t: 'ctl-accounts-state', at: 0, accounts: [r] })).slice(0, 12) : [] });
    const accounts = v ? v.accounts : [];
    if (JSON.stringify(accounts) === JSON.stringify(this.accountRows || [])) return;
    this.accountRows = accounts;
    for (const [pub, c] of this.ctlConns) if (this.ctl2(pub)) this.write(c.conn, { t: 'ctl-accounts-state', at: this.now(), accounts });
  }
  /** The host tells the open VPN code requests ([{ id, profile, kind, expiresAt }], no secrets); ctl2 phones get the whole list on every change. */
  setVpnAsks(list) {
    // validate each entry on its own so one bad entry does not hide the good ones; cap after filtering
    const reqs = [];
    for (const r of Array.isArray(list) ? list : []) {
      const v = W.validateCtl({ t: 'ctl-vpn-state', at: 0, reqs: [r] });
      if (v) reqs.push(v.reqs[0]);
      if (reqs.length >= 8) break;
    }
    if (JSON.stringify(reqs) === JSON.stringify(this.vpnAsks || [])) return;
    this.vpnAsks = reqs;
    for (const [pub, c] of this.ctlConns) if (this.ctl2(pub)) this.write(c.conn, { t: 'ctl-vpn-state', at: this.now(), reqs });
  }
  /** The host tells the HQ's status ('working' | 'idle' | 'approval'); controllers get it with the view. */
  setCtlHq(status) {
    if (!W.CTL_STATUS.includes(status) || status === this.ctlHq) return;
    this.ctlHq = status;
    for (const c of this.ctlConns.values()) this.write(c.conn, { t: 'ctl-event', seq: ++this.ctlSeq, event: { project: 'hq', status, at: this.now() } });
    this.flushCtl();
  }
  ctlView() {
    const snap = this.snap || { projects: [], workers: [], delivered: 0, groups: [] };
    return W.cleanCtlView({ name: this.name, delivered: snap.delivered || 0, hq: { status: this.ctlHq },
      projects: (snap.projects || []).map((p) => ({ id: p.id, name: p.name, engine: p.engine, status: p.status, working: p.working, sessions: p.sessions || 0, attention: p.attention, ...(p.tool ? { tool: p.tool } : {}), ...(p.group ? { group: p.group } : {}), ...(p.pin > 0 ? { pin: p.pin } : {}) })), groups: snap.groups });
  }
  /** Sends the controller view to every phone whose copy is stale, and one ctl-event per project whose status changed. */
  /** v3.178 the host's open approvals/questions as [{ project, ask }]: each ctl2 phone gets ctl-ask for a new one and ctl-ask-clear for one gone. */
  setCtlAsks(list) {
    this.ctlAsks = Array.isArray(list) ? list : [];
    this.flushCtlAsks();
  }
  flushCtlAsks() {
    const now = new Map();
    for (const { project, ask } of this.ctlAsks || []) { const line = W.validateCtl({ t: 'ctl-ask', seq: 0, project, ask }); if (line) now.set(`${project}\n${line.ask.askId}`, line); }
    for (const [pub, c] of this.ctlConns) {
      if (!this.ctl2(pub)) continue;
      const sent = c.asks || (c.asks = new Map());
      for (const [key, line] of sent) if (!now.has(key)) { sent.delete(key); this.write(c.conn, { t: 'ctl-ask-clear', seq: ++this.ctlSeq, project: line.project, askId: line.ask.askId }); }
      for (const [key, line] of now) if (!sent.has(key)) { sent.set(key, line); this.write(c.conn, { ...line, seq: ++this.ctlSeq }); }
    }
  }
  flushCtl() {
    if (!this.ctlConns.size) return;
    this.flushCtlAsks();
    const view = this.ctlView();
    if (!view) return;
    const json = JSON.stringify(view);
    for (const c of this.ctlConns.values()) {
      for (const p of view.projects) {
        const was = c.statuses.get(p.id);
        if (was && was !== p.status) this.write(c.conn, { t: 'ctl-event', seq: ++this.ctlSeq, event: { project: p.id, status: p.status, at: this.now(), ...(p.attention ? { attention: p.attention } : {}) } });
        c.statuses.set(p.id, p.status);
      }
      if (c.sentJson === json) continue;
      c.sentJson = json;
      this.write(c.conn, { t: 'ctl-view', seq: ++this.ctlSeq, view });
    }
  }


  // --- the published snapshot: at most once a second, only when it changed

  publish(snap) {
    const json = JSON.stringify(snap);
    if (json === this.snapJson) return;
    this.snap = snap;
    this.snapJson = json;
    const wait = Math.max(0, 1000 - (this.now() - this.lastPub));
    if (this.pubTimer) return;
    this.pubTimer = setTimeout(() => {
      this.pubTimer = null;
      this.lastPub = this.now();
      for (const [pub, conn] of this.conns) this.flushTo(pub, conn);
      this.flushCtl();
    }, wait);
    this.pubTimer.unref?.();
  }
  flushTo(pub, conn) {
    if (!this.snap || this.sentJson.get(pub) === this.snapJson) return;
    this.sentJson.set(pub, this.snapJson);
    this.write(conn, { t: 'state', seq: ++this.seq, snap: C.snapshotFor(this.snap, C.mayManage(this.devices, this.secrets, pub)) });
  }

  // --- v3.31 capabilities, v3.32 machine resources and catalog

  helloMsg() { return { t: 'hello', v: C.PROTOCOL, name: this.name, ...(this.appVersion ? { app: this.appVersion } : {}), caps: C.OUR_CAPS }; }
  /** Did this peer's hello (on the current connection) name the capability? A v1 peer names none. */
  peerHas(pub, cap) { return Boolean(this.peers.get(pub)?.caps.includes(cap)); }
  forgetPeer(pub) {
    for (const m of [this.peers, this.sentRes, this.sentCatalog, this.peerRes, this.peerTrusts, this.peerCatalog, this.sentAccounts, this.peerAccounts]) m.delete(pub);
  }
  /** This machine's resources: sent to peers with 'res' when it changed enough (C.resChanged). */
  publishRes(res) {
    if (!res || !C.resChanged(this.res, res)) return;
    this.res = res;
    for (const [pub, conn] of this.conns) this.flushRes(pub, conn);
  }
  flushRes(pub, conn) {
    if (!this.res || !this.peerHas(pub, 'res')) return;
    // v3.97 the same message tells that device whether its tasks run unattended here (an optional field older peers drop)
    const own = C.mayRunUnattended(this.devices, this.secrets, pub);
    const json = `${own ? 1 : 0}${JSON.stringify(this.res)}`;
    if (this.sentRes.get(pub) === json) return;
    this.sentRes.set(pub, json);
    this.write(conn, { t: 'res', res: this.res, trusted: own });
  }
  /** This machine's project catalog (display only): sent only to peers with 'catalog' that are paired and not paused (v3.101). */
  publishCatalog(catalog) {
    const clean = C.cleanCatalog(catalog);
    if (!clean) return;
    this.catalog = clean.projects;
    for (const [pub, conn] of this.conns) this.flushCatalog(pub, conn);
  }
  flushCatalog(pub, conn) {
    if (!this.peerHas(pub, 'catalog')) return;
    if (!C.mayManage(this.devices, this.secrets, pub)) {
      // it was shared on this connection: tell it to forget (an empty message, no data)
      if (this.sentCatalog.has(pub) && this.sentCatalog.get(pub) !== 'off') { this.sentCatalog.set(pub, 'off'); this.write(conn, { t: 'catalog', catalog: { projects: [], shared: false } }); }
      return;
    }
    if (!this.catalog) return;
    const json = JSON.stringify(this.catalog);
    if (this.sentCatalog.get(pub) === json) return;
    this.sentCatalog.set(pub, json);
    this.write(conn, { t: 'catalog', catalog: { projects: this.catalog } });
  }

  // --- v3.34 remote Claude login relay (cap 'accounts'; the host side needs allowAccounts for the asking device)

  /** This machine's accounts (labels, state, email only): sent to 'accounts' peers we allow account sign-in. */
  publishAccounts(list) {
    const clean = C.cleanAccounts(list);
    if (!clean) return;
    this.accounts = clean;
    for (const [pub, conn] of this.conns) this.flushAccounts(pub, conn);
  }
  flushAccounts(pub, conn) {
    if (!this.peerHas(pub, 'accounts')) return;
    if (!C.mayAccounts(this.devices, this.secrets, pub)) {
      if (this.sentAccounts.has(pub) && this.sentAccounts.get(pub) !== 'off') { this.sentAccounts.set(pub, 'off'); this.write(conn, { t: 'acct-view', accounts: [], shared: false }); }
      return;
    }
    if (!this.accounts) return;
    const json = JSON.stringify(this.accounts);
    if (this.sentAccounts.get(pub) === json) return;
    this.sentAccounts.set(pub, json);
    this.write(conn, { t: 'acct-view', accounts: this.accounts });
  }
  /** A: ask that machine to run `claude auth login` for one of its accounts. One relay per device. */
  startRemoteLogin(pub, account) {
    const conn = this.conns.get(pub);
    if (!conn) return { ok: false, reason: 'offline' };
    if (!this.peerHas(pub, 'accounts')) return { ok: false, reason: 'not-supported' };
    if (typeof account !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(account)) return { ok: false, reason: 'unknown-account' };
    for (const r of this.loginsOut.values()) if (r.pub === pub && !['ok', 'failed'].includes(r.status)) return { ok: false, reason: 'busy' };
    const id = crypto.randomBytes(8).toString('hex');
    const rec = { id, pub, account, status: 'starting', at: this.now(), timer: null };
    rec.timer = setTimeout(() => { this.write(this.conns.get(pub), { t: 'login-cancel', id }); this.endLogin(rec, false, { reason: 'timeout' }); }, this.loginTimeoutMs);
    rec.timer.unref?.();
    this.loginsOut.set(id, rec);
    for (const [k, r] of [...this.loginsOut]) if (this.loginsOut.size > 10 && ['ok', 'failed'].includes(r.status)) this.loginsOut.delete(k);
    this.write(conn, { t: 'login-start', id, account });
    this.emit('change');
    return { ok: true, id };
  }
  /** A: the sign-in URL to open in this machine's browser (checked again here). */
  loginUrl(id) {
    const r = this.loginsOut.get(id);
    return r && r.status === 'waiting' && C.loginUrlOk(r.url) ? r.url : null;
  }
  /** A: the code the person pasted goes to the host once; it is not kept. */
  sendLoginCode(id, code) {
    const r = this.loginsOut.get(id);
    const c = String(code ?? '').trim();
    if (!r || r.status !== 'waiting') return { ok: false, reason: 'not-waiting' };
    if (!C.loginCodeOk(c)) return { ok: false, reason: 'bad-code' };
    const conn = this.conns.get(r.pub);
    if (!conn) return { ok: false, reason: 'offline' };
    this.write(conn, { t: 'login-code', id, code: c });
    r.status = 'sent';
    this.emit('change');
    return { ok: true };
  }
  cancelRemoteLogin(id) {
    const r = this.loginsOut.get(id);
    if (!r || ['ok', 'failed'].includes(r.status)) return;
    this.write(this.conns.get(r.pub), { t: 'login-cancel', id });
    this.endLogin(r, false, { reason: 'cancelled' });
  }
  endLogin(r, ok, extra = {}) {
    if (['ok', 'failed'].includes(r.status)) return;
    clearTimeout(r.timer);
    r.status = ok ? 'ok' : 'failed';
    delete r.url;   // the URL is not needed any more
    Object.assign(r, extra);
    this.emit('login-result', { id: r.id, pub: r.pub, ok, ...extra });
    this.emit('change');
  }
  /** The connection to that device ended or was replaced, or it was removed: relays both ways end. */
  dropLogins(pub) {
    for (const r of this.loginsOut.values()) if (r.pub === pub) this.endLogin(r, false, { reason: 'offline' });
    this.emit('login-cancel', { device: { pub }, id: null });
  }
  // --- v3.212 remote desktop control plane (cap 'rd'): rd-open / rd-accept / rd-deny / rd-end. The media and input run on
  // their own single-use HyperDHT stream (src/rd-stream.js); this link only negotiates and revokes. The host side is
  // authorized by mayRemoteDesktop (paired, not paused, the sealed switch on), re-checked on every message.
  /** The controlled machine's switch for one device (default OFF; sealed, see sealOwn). */
  setAllowRemoteDesktop(pub, on) {
    this.devices = this.devices.map((d) => (d.pub === pub && d.kind !== 'controller' ? { ...d, allowRemoteDesktop: on === true } : d));
    this.persist();
    if (on !== true) this.dropRd(pub, 'revoked', true);
    this.emit('change');
  }
  /** v3.212 Whether this machine shares its clipboard with remote desktop sessions of a device (default ON; sealed as a restriction). */
  setShareClipboard(pub, on) {
    this.devices = this.devices.map((d) => (d.pub === pub && d.kind !== 'controller' ? { ...d, shareClipboard: on === true } : d));
    this.persist();
    this.emit('change');
  }
  /** Sessions with a device: id -> { pub, role: 'host' | 'viewer', state: 'pending' | 'live' }. */
  rdOf(pub) { return [...(this.rdSessions ||= new Map())].filter(([, s]) => s.pub === pub); }
  /** End every remote desktop session with a device (and tell it, when the link is still up and `tell`). */
  dropRd(pub, reason, tell = true) {
    for (const [id, s] of this.rdOf(pub)) {
      this.rdSessions.delete(id);
      if (s.timer) clearTimeout(s.timer);
      if (s.resolve) s.resolve({ ok: false, reason });   // a pending viewer open must not hang
      const conn = this.conns.get(pub);
      if (tell && conn && reason !== 'offline' && reason !== 'removed') this.write(conn, { t: 'rd-end', id, reason });
      this.emit('rd-end', { device: { pub }, id, role: s.role, reason });
    }
  }
  /** Controlling side: ask a device for its screen. Resolves { ok:true, id, accept } or { ok:false, reason }. */
  rdOpen(pub, { want = { input: true, clip: true }, view = { w: 0, h: 0, dpr: 1 }, timeoutMs = 15000 } = {}) {
    const conn = this.conns.get(pub);
    if (!conn || !this.peerHas(pub, 'rd')) return Promise.resolve({ ok: false, reason: 'offline' });
    const id = crypto.randomBytes(8).toString('hex');
    this.rdSessions ||= new Map();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.rdSessions.delete(id); this.write(this.conns.get(pub), { t: 'rd-end', id, reason: 'error' }); resolve({ ok: false, reason: 'timeout' }); }, timeoutMs);
      this.rdSessions.set(id, { pub, role: 'viewer', state: 'pending', timer, resolve });
      this.write(conn, { t: 'rd-open', id, want, view });
    });
  }
  /** Either side ends a session it is part of. */
  rdEnd(id, reason = 'user') {
    const s = this.rdSessions?.get(id);
    if (!s) return false;
    this.rdSessions.delete(id);
    if (s.timer) clearTimeout(s.timer);
    const conn = this.conns.get(s.pub);
    if (conn) this.write(conn, { t: 'rd-end', id, reason });
    if (s.resolve) s.resolve({ ok: false, reason });
    this.emit('rd-end', { device: { pub: s.pub }, id, role: s.role, reason });
    return true;
  }
  /** Host side, per input/clip batch: is the session still authorized? Ends it when not. */
  rdStillAllowed(id) {
    const s = this.rdSessions?.get(id);
    if (!s) return false;
    if (s.role === 'host' && !C.mayRemoteDesktop(this.devices, this.secrets, s.pub)) { this.dropRd(s.pub, 'revoked'); return false; }
    return true;
  }
  handleRd(conn, d, m) {
    if (!this.peerHas(d.pub, 'rd')) return;
    this.rdSessions ||= new Map();
    if (m.t === 'rd-open') {
      const deny = (reason) => { this.emit('rd-denied', { device: d, id: m.id, reason }); this.write(conn, { t: 'rd-deny', id: m.id, reason }); };   // link-level refusals reach the audit log
      const dev = C.trusted(this.devices, this.secrets, d.pub);
      if (!dev || dev.kind === 'controller') return deny('not-allowed');
      if (!C.isOwn(this.devices, this.secrets, d.pub)) return deny('paused');
      if (!C.mayRemoteDesktop(this.devices, this.secrets, d.pub)) return deny('off');
      if ([...this.rdSessions.values()].some((s) => s.role === 'host')) return deny('busy');
      if (!this.limiter.take(d.pub)) return deny('rate-limited');
      if (!this.listenerCount('rd-open')) return deny('off');
      const rec = { pub: d.pub, role: 'host', state: 'pending' };
      this.rdSessions.set(m.id, rec);
      rec.timer = setTimeout(() => { if (rec.state === 'pending') { this.rdSessions.delete(m.id); deny('busy'); } }, 15000);
      this.emit('rd-open', { device: d, id: m.id, want: m.want, view: m.view,
        accept: (info) => {
          if (this.rdSessions.get(m.id) !== rec || !C.mayRemoteDesktop(this.devices, this.secrets, d.pub)) return false;   // revoked while the host prepared
          rec.state = 'live'; clearTimeout(rec.timer); rec.timer = null;
          this.write(this.conns.get(d.pub), { t: 'rd-accept', id: m.id, server: info.server, token: info.token, os: info.os, clip: info.clip !== false, displays: info.displays || [] });
          return true;
        },
        deny: (reason) => { if (this.rdSessions.get(m.id) === rec) { this.rdSessions.delete(m.id); clearTimeout(rec.timer); this.write(this.conns.get(d.pub), { t: 'rd-deny', id: m.id, reason }); } } });
    } else if (m.t === 'rd-accept' || m.t === 'rd-deny') {
      const s = this.rdSessions.get(m.id);
      if (!s || s.pub !== d.pub || s.role !== 'viewer' || s.state !== 'pending') return;   // only an answer to our own open
      clearTimeout(s.timer); s.timer = null;
      if (m.t === 'rd-deny') { this.rdSessions.delete(m.id); s.resolve({ ok: false, reason: m.reason }); return; }
      s.state = 'live';
      s.resolve({ ok: true, id: m.id, accept: { server: m.server, token: m.token, os: m.os, clip: m.clip !== false, displays: m.displays } });
      this.emit('rd-accepted', { device: d, id: m.id, accept: m });
    } else if (m.t === 'rd-end') {
      const s = this.rdSessions.get(m.id);
      if (!s || s.pub !== d.pub) return;
      this.rdSessions.delete(m.id);
      if (s.timer) clearTimeout(s.timer);
      if (s.resolve) s.resolve({ ok: false, reason: m.reason });
      this.emit('rd-end', { device: d, id: m.id, role: s.role, reason: m.reason });
    }
  }
  handleLogin(conn, d, m) {
    if (!this.peerHas(d.pub, 'accounts')) return;   // never expected from a peer without the capability
    if (m.t === 'acct-view') {
      if (m.shared) this.peerAccounts.set(d.pub, m.accounts); else this.peerAccounts.delete(d.pub);
      this.emit('change');
    } else if (m.t === 'login-start') {
      if (!C.mayAccounts(this.devices, this.secrets, d.pub)) return this.write(conn, { t: 'login-result', id: m.id, ok: false, reason: 'not-allowed' });
      const reply = (msg) => { const c = this.conns.get(d.pub); if (c === conn) this.write(c, { ...msg, id: m.id }); };
      if (!this.limiter.take(d.pub)) return reply({ t: 'login-result', ok: false, reason: 'rate-limited' });
      if (!this.listenerCount('login-start')) return reply({ t: 'login-result', ok: false, reason: 'not-supported' });
      this.emit('login-start', { device: d, id: m.id, account: m.account, reply });
    } else if (m.t === 'login-code' || m.t === 'login-cancel') {
      if (!C.mayAccounts(this.devices, this.secrets, d.pub)) return;
      this.emit(m.t, { device: d, id: m.id, ...(m.t === 'login-code' ? { code: m.code } : {}) });
    } else if (m.t === 'login-url') {
      const r = this.loginsOut.get(m.id);
      if (!r || r.pub !== d.pub || r.status !== 'starting') return;
      if (!C.loginUrlOk(m.url)) { this.write(conn, { t: 'login-cancel', id: m.id }); return this.endLogin(r, false, { reason: 'bad-url' }); }
      Object.assign(r, { status: 'waiting', url: m.url, prompt: m.prompt });
      this.emit('change');
    } else if (m.t === 'login-result') {
      const r = this.loginsOut.get(m.id);
      if (r && r.pub === d.pub) this.endLogin(r, m.ok, { ...(m.email ? { email: m.email } : {}), ...(m.reason ? { reason: m.reason } : {}) });
    }
  }

  // --- the trust list

  rename(pub, name) { this.devices = this.devices.map((d) => (d.pub === pub ? { ...d, name: C.deviceName(name, d.name) } : d)); this.persist(); this.emit('change'); }
  /** v3.101 the one control per device: `on` false = paused (nothing is accepted from it: commands, tasks, project
   *  actions, session reads, handoffs, sign-in relays), true = resumed. Called only by the link:setPaused IPC handler
   *  (this machine's own Devices UI): no link message and no office MCP tool reaches it. */
  setOwn(pub, on) {
    if (!this.devices.some((d) => d.pub === pub)) return;
    this.devices = this.devices.map((d) => (d.pub === pub ? { ...d, own: on === true } : d));
    this.persist();
    const conn = this.conns.get(pub);
    // sent again right away: a paused device drops the worker descriptions and the catalog now, a resumed one has them at once
    if (conn) { this.sentJson.delete(pub); this.flushTo(pub, conn); this.flushRes(pub, conn); this.flushCatalog(pub, conn); this.flushAccounts(pub, conn); }
    if (on !== true) {
      this.dropDisallowedIn(pub);                                                        // an open offer or arriving transfer is refused
      for (const s of this.sessOf(pub)) this.endSess(s.key, 'not-allowed', 'revoked');   // a session it reads ends at once
      this.emit('login-cancel', { device: { pub }, id: null });                          // a relay it started here stops
      this.dropRd(pub, 'revoked');                                                       // v3.212 a remote desktop session ends at once
    }
    this.emit('own', { pub, on: on === true });   // the host refuses what that device still has queued
    this.emit('change');
  }
  setAllowHandoff(pub, on) {
    this.devices = this.devices.map((d) => (d.pub === pub ? { ...d, allowHandoff: on === true } : d));
    this.persist();
    this.dropDisallowedIn(pub);   // turned off: what that device has in flight here is refused too
    this.emit('change');
  }
  /** v3.31 "Allow account sign-in": v3.34 the account list goes to that device and it may start a login relay here. */
  setAllowAccounts(pub, on) {
    this.devices = this.devices.map((d) => (d.pub === pub ? { ...d, allowAccounts: on === true } : d));
    this.persist();
    const conn = this.conns.get(pub);
    if (conn) this.flushAccounts(pub, conn);
    if (on !== true) this.emit('login-cancel', { device: { pub }, id: null });   // a relay it started here stops
    this.emit('change');
  }
  setName(name) {
    this.name = C.deviceName(name, this.name);
    for (const conn of this.conns.values()) this.write(conn, this.helloMsg());
    this.persist(); this.emit('change');
  }
  async remove(pub) {
    const secret = this.secrets[pub];
    this.devices = this.devices.filter((d) => d.pub !== pub);
    delete this.secrets[pub];
    this.sessOpens.delete(pub);
    for (const s of this.sessOf(pub)) this.endSess(s.key, null, 'removed');   // v3.100 unpaired: nothing more is sent
    this.dropSessIn(pub, 'removed');
    this.conns.get(pub)?.destroy();
    this.conns.delete(pub);
    this.ctlConns.get(pub)?.conn.destroy();
    this.ctlConns.delete(pub);
    this.emit('push-unpair', pub);
    this.remotes.delete(pub);
    this.forgetPeer(pub);
    this.dropLogins(pub);
    this.dropRd(pub, 'removed');
    for (const [id, r] of this.reportsOut) if (r.pub === pub) this.reportsOut.delete(id);   // its reports go with it
    for (const [id, o] of this.projOps) if (o.pub === pub) this.endProjOp(id, { ok: false, reason: 'removed' });   // v3.33
    this.saveReports();
    this.persist();
    this.emit('change');
    if (secret) await this.swarm?.leave(C.pairTopic(secret)).catch(() => {});
    await this.maybeStopSwarm();
  }

  persist() { this.emit('persist', { name: this.name, devices: this.devices, secrets: { ...this.secrets } }); }

  /** What the renderer sees. No keys or secrets. */
  view() {
    return {
      name: this.name, id: this.pub.slice(0, 8),
      pairing: this.pairing ? { role: this.pairing.role, code: this.pairing.role === 'inviter' ? this.pairing.code : null, expiresAt: this.pairing.expiresAt, ...(this.pairing.kind ? { kind: this.pairing.kind, pub: this.pub } : {}) } : null,
      // v3.121 paired phones: never among the devices (remote offices, office_machines, HQ targets)
      phones: this.devices.filter((d) => d.kind === 'controller').map((d) => ({ id: d.pub, name: d.name, addedAt: d.addedAt, online: this.ctlConns.has(d.pub), sealed: d.ctl === true })),
      devices: C.offices(this.devices).map((d) => {
        const peer = this.peers.get(d.pub);
        return { id: d.pub, name: d.name, addedAt: d.addedAt, own: d.own === true, allowHandoff: d.allowHandoff, allowAccounts: d.allowAccounts, allowRemoteDesktop: d.allowRemoteDesktop === true, shareClipboard: d.shareClipboard !== false, online: this.conns.has(d.pub),
          trustsUs: this.peerTrusts.has(d.pub) ? this.peerTrusts.get(d.pub) : null,   // v3.97 null = unknown (offline, or an older Agent Office there)
          // v3.31/v3.32: null = no hello yet; v 1 = an older Agent Office there (no caps)
          v: peer ? peer.v : null, app: peer?.app || '', caps: peer?.caps || [], res: this.peerRes.get(d.pub) || null, catalog: this.peerCatalog.get(d.pub) || null, accounts: this.peerAccounts.get(d.pub) || null };
      }),
      self: { app: this.appVersion, res: this.res, catalog: this.catalog || [] },
      // v3.34 our login relays on other machines: no URL or code, only the sign-in page's host
      logins: [...this.loginsOut.values()].slice(-5).map((r) => ({ id: r.id, device: r.pub, deviceName: this.devices.find((d) => d.pub === r.pub)?.name || '?', account: r.account,
        status: r.status, ...(r.url ? { host: new URL(r.url).hostname } : {}), ...(r.prompt ? { prompt: r.prompt } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.email ? { email: r.email } : {}), at: r.at })),
      remotes: [...this.remotes].map(([pub, r]) => ({ device: pub, name: this.devices.find((d) => d.pub === pub)?.name || '?', at: r.at, ...r.snap })),
      outgoing: this.outgoing.map((o) => ({ ...o, deviceName: this.devices.find((d) => d.pub === o.pub)?.name || '?' })),
      handoffs: {
        out: [...this.handoffsOut.values()].slice(-5).map((h) => ({ id: h.id, device: h.pub, deviceName: this.devices.find((d) => d.pub === h.pub)?.name || '?', name: h.name, stage: h.stage, sent: h.sent, total: h.total, ...(h.reason ? { reason: h.reason } : {}), ...(h.applied ? { applied: h.applied } : {}), at: h.at })),
        in: [...this.handoffsIn.values()].map((h) => ({ id: h.id, device: h.pub, deviceName: this.devices.find((d) => d.pub === h.pub)?.name || '?', name: h.offer.name, dir: h.offer.dir, mcp: h.offer.mcp || null, stage: h.stage, got: h.bytes.pack + h.bytes.bundle, total: h.offer.pack.size + (h.offer.bundle?.size || 0), at: h.at })),
      },
    };
  }

  async destroy() {
    try { this.meetUnsub?.(); } catch { /* ignore */ }
    clearInterval(this.sessSweep);
    clearInterval(this.offlineTimer);
    for (const key of [...this.sessOut.keys()]) this.endSess(key, null, 'offline');
    this.destroyed = true;
    this.flushTasks();
    clearTimeout(this.pubTimer);
    for (const id of [...this.projOps.keys()]) this.endProjOp(id, { ok: false, reason: 'offline' });
    if (this.pairing) { clearTimeout(this.pairing.timer); clearInterval(this.pairing.retry); this.pairing.reject?.(new Error('cancelled')); this.pairing = null; }
    const s = this.swarm;
    this.swarm = null;
    if (s) await s.destroy().catch(() => {});
  }
}

module.exports = { Link };
