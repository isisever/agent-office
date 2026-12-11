// The phone side of the v3.121 controller protocol: pair from a scanned QR URL, then read ctl-view / ctl-event and
// send ctl-hq. Runs in the Bare worklet (crypto-shim, bare hyperswarm) and in Node (dev-run.mjs, app/test). The wire
// and pairing code is app/src/link-wire.js itself: one implementation for the desktop and the phone.
'use strict';
const W = require('../../app/src/link-wire.js');

const RECONNECT_LADDER_MS = [4000, 10000, 20000, 40000, 60000];

class CtlClient {
  /**
   * @param {{ Hyperswarm: any, crypto: any, keyPair: { publicKey: Uint8Array, secretKey: Uint8Array }, name?: string,
   *   bootstrap?: any[], paired?: { pub: string, secret: string, name: string } | null, onEvent?: (e: any) => void }} o
   */
  constructor(o) {
    this.o = o;
    this.wire = W.createWire(o.crypto);
    this.pub = W.hex(o.keyPair.publicKey);
    this.name = W.deviceName(o.name, 'iPhone');
    this.paired = o.paired || null;   // { pub, secret, name }: the desktop this phone controls
    this.conn = null;
    this.view = null;
    this.onEvent = o.onEvent || (() => {});
    this.pairing = null;
    this.swarm = this.makeSwarm();
    this.hqWaits = new Map();
    this.peerCaps = null;   // null until the desktop's hello arrives on the current connection
    this.capWaits = [];
    this.meetWaits = new Map();   // meeting requests waiting for the frame with their id
  }
  makeSwarm() {
    const swarm = new this.o.Hyperswarm({ keyPair: this.o.keyPair, ...(this.o.bootstrap ? { bootstrap: this.o.bootstrap } : {}),
      // only the desktop named by the QR (pairing) or the paired one may connect
      firewall: (remote) => W.hex(remote) !== (this.pairing?.pub || this.paired?.pub) });
    swarm.on('connection', (conn) => this.onConnection(conn));
    return swarm;
  }
  /**
   * First-connect recovery: replaces the swarm with a fresh one (new DHT socket and routing table) and looks the topic up
   * again. The first sockets of a fresh install can be dead (the iOS local-network prompt blocks them, the DHT has not
   * bootstrapped), and the old swarm's per-peer retry back-off keeps a peer it failed to reach away for a long time.
   */
  rebuildSwarm(p) {
    const old = this.swarm;
    this.swarm = this.makeSwarm();
    Promise.resolve(old.destroy()).catch(() => {});
    const d = this.swarm.join(p.topic, { server: false, client: true });
    clearInterval(p.retry);
    p.retry = setInterval(() => d.refresh().catch(() => {}), 3000);
    if (this.paired) this.swarm.join(this.wire.pairTopic(this.paired.secret), { server: true, client: true });
  }
  /** Resolves with the desktop's caps once its hello has arrived (at once if known); null when none comes within ms. */
  waitCaps(ms = 3000) {
    if (this.peerCaps) return Promise.resolve(this.peerCaps);
    return new Promise((resolve) => {
      const w = (caps) => { clearTimeout(t); resolve(caps); };
      const t = setTimeout(() => { const i = this.capWaits.indexOf(w); if (i >= 0) this.capWaits.splice(i, 1); resolve(null); }, ms);
      t.unref?.();
      this.capWaits.push(w);
    });
  }
  /** Like write, but resolves true once the line has left for the socket (false when there is no connection). */
  writeFlush(m) {
    const line = W.encode(m);
    if (!line || !this.conn || this.conn.destroyed) return Promise.resolve(false);
    return new Promise((resolve) => { try { this.conn.write(line, () => resolve(true)); } catch { resolve(false); } });
  }
  write(m) { const line = W.encode(m); if (line && this.conn && !this.conn.destroyed) this.conn.write(line); }

  /** Pairs from a scanned `agentoffice://pair?...` URL. Resolves with { pub, secret, name } (store it sealed). */
  pair(url, { ttlMs = W.PAIR_TTL_MS, rebuildAtMs = [10000, 25000], giveUpMs = 45000 } = {}) {
    const q = W.parsePairUrl(url);
    if (!q) return Promise.reject(new Error('bad-url'));
    this.cancelPair('cancelled');   // a second scan replaces the first
    const { topic, key } = this.wire.pairSecrets(q.code);
    return new Promise((resolve, reject) => {
      const p = { ...q, key, topic, retry: null, timer: null, resolve: (v) => { this.endPair(p); resolve(v); }, reject: (e) => { this.endPair(p); reject(e); } };
      p.timer = setTimeout(() => p.reject(new Error('expired')), ttlMs);
      this.pairing = p;
      // a first connection must reach the Mac (its pair-hello proved) soon: rebuild the swarm twice, then fail visibly
      // instead of showing "Pairing" for the whole code lifetime. Once the Mac is asking its person (proved), wait.
      p.watch = rebuildAtMs.map((ms) => setTimeout(() => { if (this.pairing === p && !p.proved) this.rebuildSwarm(p); }, ms));
      p.watch.push(setTimeout(() => { if (this.pairing === p && !p.proved) p.reject(new Error('unreachable')); }, giveUpMs));
      for (const w of p.watch) w.unref?.();
      const d = this.swarm.join(topic, { server: false, client: true });
      p.retry = setInterval(() => d.refresh().catch(() => {}), 3000);
    });
  }
  /** Stops a pairing attempt: no retry left, the code's topic left. */
  endPair(p) {
    clearTimeout(p.timer);
    clearInterval(p.retry);
    for (const w of p.watch || []) clearTimeout(w);
    if (this.pairing === p) this.pairing = null;
    this.swarm.leave(p.topic).catch(() => {});
  }
  /** Rejects the pairing in progress, if any (reason: its error message). */
  cancelPair(reason = 'cancelled') { if (this.pairing) this.pairing.reject(new Error(reason)); }
  /**
   * Reconnects to the paired desktop (its pair topic) and keeps trying until a connection is up: the same recovery as a
   * first pairing. The swarm is rebuilt (new DHT socket) on a back-off ladder and the topic is looked up again every 3 s.
   * All timers stop once connected and start again when the connection drops.
   */
  connect() {
    if (!this.paired) return;
    this.joinPaired();
    this.startRecovery();
  }
  joinPaired() {
    this.disc = this.swarm.join(this.wire.pairTopic(this.paired.secret), { server: true, client: true });
    return this.disc;
  }
  /** Delay before rebuild number `i` (0-based) of one recovery round: 4 s, 10 s, 20 s, 40 s, then every 60 s. */
  static rebuildDelay(i) { return RECONNECT_LADDER_MS[Math.min(i, RECONNECT_LADDER_MS.length - 1)]; }
  startRecovery({ immediate = false } = {}) {
    if (!this.paired || this.pairing || (this.conn && !this.conn.destroyed)) return;
    this.stopRecovery();
    const rec = { rebuilds: 0, refresh: null, timer: null };
    this.rec = rec;
    const d = this.diagState || (this.diagState = { attempts: 0, lastAttemptAt: 0, lastRebuildAt: 0 });
    rec.refresh = setInterval(() => { if (this.rec !== rec) return; d.attempts++; d.lastAttemptAt = Date.now(); this.disc?.refresh?.().catch?.(() => {}); }, 3000);
    rec.refresh.unref?.();
    const next = () => {
      rec.timer = setTimeout(() => {
        if (this.rec !== rec) return;
        this.rebuildPaired();
        rec.rebuilds++;
        next();
      }, CtlClient.rebuildDelay(rec.rebuilds));
      rec.timer.unref?.();
    };
    if (immediate) { this.rebuildPaired(); rec.rebuilds++; }
    next();
  }
  stopRecovery() {
    const rec = this.rec;
    this.rec = null;
    if (!rec) return;
    clearInterval(rec.refresh);
    clearTimeout(rec.timer);
  }
  /** Replaces the swarm with a fresh one (new DHT socket) and joins the paired topic again. */
  rebuildPaired() {
    if (!this.paired || this.pairing) return;
    const old = this.swarm;
    this.swarm = this.makeSwarm();
    Promise.resolve(old.destroy()).catch(() => {});
    this.joinPaired();
    const d = this.diagState || (this.diagState = { attempts: 0, lastAttemptAt: 0, lastRebuildAt: 0 });
    d.lastRebuildAt = Date.now();
    this.onEvent({ t: 'diag', line: this.diagLine('rebuild') });
  }
  /** App back in the foreground: wake the swarm and, when not connected, rebuild it at once. */
  async resume() {
    await this.swarm.resume?.()?.catch?.(() => {});
    if (!this.paired || this.pairing || (this.conn && !this.conn.destroyed)) return;
    this.startRecovery({ immediate: true });
  }
  /** What the diagnostics show: the last connect attempt, the attempt count and the DHT state. */
  diag() {
    const d = this.diagState || { attempts: 0, lastAttemptAt: 0, lastRebuildAt: 0 };
    const dht = this.swarm?.dht;
    return { attempts: d.attempts, lastAttemptAt: d.lastAttemptAt, lastRebuildAt: d.lastRebuildAt, connected: !!(this.conn && !this.conn.destroyed),
      dht: !dht ? 'none' : dht.destroyed ? 'destroyed' : dht.suspended ? 'suspended' : dht.online ? 'online' : dht.bootstrapped ? 'bootstrapped' : 'offline' };
  }
  diagLine(why) {
    const g = this.diag();
    const ago = (t) => (t ? `${Math.round((Date.now() - t) / 1000)}s ago` : 'never');
    return `connect ${why}: attempts=${g.attempts} last=${ago(g.lastAttemptAt)} rebuilt=${ago(g.lastRebuildAt)} dht=${g.dht}`;
  }

  onConnection(conn) {
    conn.on('error', () => {});
    const remote = W.hex(conn.remotePublicKey);
    const p = this.pairing;
    let paired = this.paired && this.paired.pub === remote && !p;
    let proved = false;   // this phone sent its pair-hello on this connection
    // closed after the phone proved the code but before pair-ok: the desktop said no (or went away), so end at once
    conn.on('close', () => {
      if (this.conn === conn && !paired) this.conn = null;
      if (proved && !paired && p && this.pairing === p) p.reject(new Error('declined'));
    });
    const r = new W.LineReader((raw) => {
      if (paired) return this.handle(raw);
      const m = W.validatePair(raw);
      if (!m || !p || this.pairing !== p || m.kind !== 'controller') return conn.destroy();
      const bad = () => { conn.destroy(); p.reject(new Error('bad-proof')); };   // a wrong proof: this code is not that desktop's
      if (m.t === 'pair-hello') {
        if (!this.wire.proofOk(p.key, 'inviter', remote, this.pub, m.proof)) return bad();
        // scanning the QR is this person's yes: prove the code at once
        this.conn = conn;
        this.write({ t: 'pair-hello', name: this.name, proof: this.wire.pairProof(p.key, 'joiner', this.pub, remote), kind: 'controller' });
        proved = true;
        p.proved = true;
      } else if (m.t === 'pair-ok') {
        if (!this.wire.proofOk(p.key, 'ok', remote, this.pub, m.proof)) return bad();
        this.paired = { pub: remote, secret: m.secret, name: m.name };
        this.swarm.join(this.wire.pairTopic(m.secret), { server: true, client: true });
        paired = true;
        this.session(conn);
        p.resolve(this.paired);
      }
    });
    conn.on('data', (chunk) => { if (!r.push(chunk)) conn.destroy(); });
    if (paired) this.session(conn);
  }
  session(conn) {
    if (this.conn && this.conn !== conn) this.conn.destroy();
    this.conn = conn;
    this.stopRecovery();   // connected: no rebuild or refresh timer is needed
    this.write({ t: 'hello', v: 2, name: this.name, caps: [...W.CTL_CAPS, 'team'] });   // 'sess': it reads the HQ session
    const beat = setInterval(() => this.write({ t: 'ping' }), 5000);
    beat.unref?.();
    conn.on('close', () => {
      clearInterval(beat);
      if (this.conn === conn) { this.conn = null; this.failWaits(); }   // no answer can come on a closed connection
      if (this.conn === null) { this.peerCaps = null; for (const w of this.capWaits.splice(0)) w(null); }
      this.onEvent({ t: 'offline' });
      if (this.conn === null) this.startRecovery();   // dropped: look for the desktop again
    });
    this.onEvent({ t: 'online' });
  }
  handle(raw) {
    if (raw?.t === 'hello') {
      this.peerCaps = Array.isArray(raw.caps) ? raw.caps.filter((c) => typeof c === 'string') : [];
      const ws = this.capWaits?.splice(0) || [];
      for (const w of ws) w(this.peerCaps);
      this.onEvent({ t: 'peer-caps', caps: this.peerCaps });   // the phone shows features by cap (sess-older)
      return;
    }   // what this desktop understands (ctl2 = project screen, send, answer, stop)
    if (typeof raw?.t === 'string' && raw.t.startsWith('meet-')) {   // meetings frames (cap 'meetings'): answers by id, pushes as events
      const w = raw.id && this.meetWaits.get(raw.id);
      if (w) { this.meetWaits.delete(raw.id); return w(raw); }
      return this.onEvent(raw);
    }
    if (raw?.t === 'sess-items' || raw?.t === 'sess-end' || raw?.t === 'sess-older-items') return this.onEvent(raw);   // the HQ session (hqSession)
    const m = W.validateCtl(raw);   // ctl2 answers: the Swift side parses them defensively
    if (!m) return;   // ping and hello are not used here
    if (m.t === 'ctl-view') this.view = m.view;
    if (m.t === 'ctl-hq-status' || m.t === 'ctl-reports' || m.t === 'ctl-board') { const w = this.hqWaits.get(m.id); if (w) { this.hqWaits.delete(m.id); w(m); } }
    this.onEvent(m);
  }
  /** Types one HQ turn on the desktop → the ctl-hq-status answer. */
  hq(text, id = `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`) {
    return this.ask(id, { t: 'ctl-hq', id, text });
  }
  reports(limit = 20, id = `r${Date.now().toString(36)}`) {
    return this.ask(id, { t: 'ctl-reports', id, limit });
  }
  /** Sends a request and waits for its answer; offline (now, or before the answer) → { status: 'rejected', reason: 'offline' }. */
  ask(id, m) {
    return new Promise((resolve) => {
      if (!this.conn || this.conn.destroyed) return resolve({ id, status: 'rejected', reason: 'offline' });
      this.hqWaits.set(id, resolve);
      this.write(m);
    });
  }
  /** Settles every pending request as offline. */
  failWaits() {
    const waits = [...this.hqWaits];
    this.hqWaits.clear();
    for (const [id, resolve] of waits) resolve({ id, status: 'rejected', reason: 'offline' });
    for (const [id, w] of [...this.meetWaits]) { this.meetWaits.delete(id); w({ id, ok: false, reason: 'offline' }); }
  }
  /** Reads the HQ session: sess-items / sess-end arrive as events. keep() every minute or so; close() ends it. */
  hqSession(id = `s${Date.now().toString(36)}`) {
    this.write({ t: 'sess-open', id, project: 'hq' });
    return { id, keep: () => this.write({ t: 'sess-keep', id }), close: () => this.write({ t: 'sess-close', id }) };
  }
  // --- Meetings (phone) ---
  /** Sends a meet-* request and waits for the frame with its id; offline or no answer in timeoutMs -> { ok: false, reason }. */
  meetAsk(m, timeoutMs = 20000) {
    const id = m.id || `mt${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
    return new Promise((resolve) => {
      if (!this.conn || this.conn.destroyed) return resolve({ id, ok: false, reason: 'offline' });
      const timer = setTimeout(() => { this.meetWaits.delete(id); resolve({ id, ok: false, reason: 'timeout' }); }, timeoutMs);
      this.meetWaits.set(id, (f) => { clearTimeout(timer); resolve(f); });
      this.write({ ...m, id });
    });
  }
  meetList() { return this.meetAsk({ t: 'meet-list' }); }
  /** One page of a meeting part ('analysis' | 'transcript'); pass the previous answer's `next` as cursor. */
  meetGet(mid, part, cursor) { return this.meetAsk({ t: 'meet-get', mid, part, ...(cursor !== undefined ? { cursor } : {}) }); }
  /** Reads every page of a part: resolves with the concatenated data array (transcript) or the pages (analysis). */
  async meetGetAll(mid, part) {
    const pages = []; let cursor = 0;
    for (let guard = 0; guard < 1000; guard++) {
      const f = await this.meetGet(mid, part, cursor);
      if (!f || f.t !== 'meet-part') return { ok: false, pages };
      pages.push(f.data);
      if (f.last || f.next === undefined || f.next === null) return { ok: true, pages };
      cursor = f.next;
    }
    return { ok: false, pages };
  }
  /**
   * Uploads one chunk with resume: begin -> data from the Mac's `have` -> end. `read(off, len)` returns a Buffer/Uint8Array.
   * Resolves { ok, reason? }. The caller sends meet-up-done after the last chunk.
   */
  async meetUpload({ mid, title, createdAt, chunk, size, sha256, read, frameBytes = 32768 }) {
    const begin = await this.meetAsk({ t: 'meet-up-begin', mid, title, createdAt, chunk, size, sha256, ext: 'm4a' });
    if (!begin || begin.ok !== true) return { ok: false, reason: begin?.reason || 'begin' };
    let off = Number.isInteger(begin.have) && begin.have >= 0 && begin.have <= size ? begin.have : 0;
    while (off < size) {
      const n = Math.min(frameBytes, size - off);
      const buf = await read(off, n);
      this.write({ t: 'meet-up-data', mid, chunk, off, data: Buffer.from(buf).toString('base64') });
      off += n;
    }
    const end = await this.meetAsk({ t: 'meet-up-end', mid, chunk });
    return end?.ok === true ? { ok: true } : { ok: false, reason: end?.reason || 'end' };
  }
  meetDone(mid, chunks, durationMs) { return this.meetAsk({ t: 'meet-up-done', mid, chunks, durationMs }); }

  destroy() { this.stopRecovery(); this.cancelPair('destroyed'); this.failWaits(); try { this.conn?.destroy(); } catch {} return this.swarm.destroy(); }
}

module.exports = { CtlClient };
