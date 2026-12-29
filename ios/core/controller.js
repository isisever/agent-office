// The phone controller behind an IPC of newline-JSON frames (each at most 64 KB), shared by worklet.js (Swift over
// Bare.IPC) and dev-run.mjs (stdin/stdout under Node). The Swift side keeps the key seed and the paired record in the
// keychain and hands them back at init.
//   In:  {t:'init', name?, seed?, paired?} {t:'pair', url} {t:'send', msg} {t:'refresh'} {t:'suspend'} {t:'resume'} {t:'push-token', token, env} {t:'push-off'} {t:'app-state', state} {t:'forget'}
//   Out: {t:'ready', pub, seed} {t:'status', state} {t:'paired', paired} {t:'recv', msg} {t:'log', line} {t:'fatal', error}
'use strict';
const W = require('../../app/src/link-wire.js');
const { CtlClient } = require('./ctl-client.js');

// what the phone may send through {t:'send'}: an HQ turn, a reports request, reading a session, and (ctl2) the project
// screen, sending a message, answering an approval and stopping a turn
// an old desktop drops a connection after 20 invalid messages, so these go only to a desktop whose hello advertised 'ctl2'
const CTL2_ONLY = new Set(['ctl-proj', 'ctl-members', 'ctl-send', 'ctl-answer', 'ctl-stop', 'ctl-stop-task', 'ctl-stop-all', 'ctl-close', 'ctl-retry', 'ctl-away', 'ctl-vpn-code', 'ctl-vpn-cancel', 'ctl-new-session', 'ctl-team', 'ctl-avatar', 'ctl-machines', 'ctl-machine-send']);
const SENDABLE = new Set(['ctl-hq', 'ctl-reports', 'ctl-board', 'sess-open', 'sess-keep', 'sess-close', 'sess-older', 'ctl-proj', 'ctl-members', 'ctl-send', 'ctl-answer', 'ctl-stop', 'ctl-stop-task', 'ctl-stop-all', 'ctl-close', 'ctl-retry', 'ctl-away', 'ctl-vpn-code', 'ctl-vpn-cancel', 'ctl-attach-begin', 'ctl-attach-chunk', 'ctl-attach-end', 'ctl-attach-cancel', 'ctl-new-session', 'ctl-team', 'ctl-avatar', 'ctl-machines', 'ctl-machine-send', 'meet-list', 'meet-get', 'meet-up-begin', 'meet-up-data', 'meet-up-end', 'meet-up-done']);
const isId = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64;
const isHex = (s, n) => typeof s === 'string' && s.length === n * 2 && /^[0-9a-f]+$/.test(s);

/**
 * @param {{ Hyperswarm: any, DHT: any, crypto: any, out: (m: any) => void, bootstrap?: any[] }} o
 * @returns {{ push: (chunk: any) => boolean, command: (m: any) => Promise<void>, destroy: () => Promise<void> }}
 */
function createController(o) {
  let client = null;
  let state = { name: 'iPhone', seed: '', paired: null };
  const emit = (m) => { if (W.encode(m)) o.out(m); else o.out({ t: 'log', line: `dropped an oversized ${m.t} frame` }); };
  const log = (line) => emit({ t: 'log', line });
  const status = (s) => emit({ t: 'status', state: s });

  // Push state kept across reconnects: the desktop registers the token with the relay (the phone never calls it).
  // Wire messages carry both `t` (this link's key) and `type` (the push contract's key) with the same value.
  const push = { token: null, env: 'production', off: false, appState: null };
  // Push frames go only to a desktop that advertises the 'push' cap (an older Mac would count them as invalid frames).
  // Resolves once the frame is flushed to the socket (false when it is not sent).
  async function pushWrite(m) {
    const c = client;
    if (!c) return false;
    const caps = c.peerCaps || (await c.waitCaps(3000));
    if (!caps || !caps.includes('push') || c !== client) return false;
    return c.writeFlush({ ...m, type: m.t });
  }
  async function pushSync() {
    if (push.off) await pushWrite({ t: 'push-off' });
    else if (push.token) await pushWrite({ t: 'push-token', token: push.token, env: push.env });
    if (push.appState) await pushWrite({ t: 'app-state', state: push.appState });
  }
  function onEvent(e) {
    if (e.t === 'online') { status('online'); pushSync().catch(() => {}); return; }
    if (e.t === 'offline') return status('offline');
    if (e.t === 'diag') return log(e.line);
    emit({ t: 'recv', msg: e });
  }
  async function start() {
    if (client) await client.destroy().catch(() => {});
    const seed = isHex(state.seed, 32) ? W.fromHex(state.seed) : o.crypto.randomBytes(32);
    state.seed = W.toHex(seed);
    const keyPair = o.DHT.keyPair(seed);
    client = new CtlClient({ Hyperswarm: o.Hyperswarm, crypto: o.crypto, keyPair, name: state.name, bootstrap: o.bootstrap, paired: state.paired, onEvent });
    emit({ t: 'ready', pub: W.hex(keyPair.publicKey), seed: state.seed });
    if (state.paired) { status('connecting'); client.connect(); log(client.diagLine('start')); } else status('unpaired');
  }

  async function command(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'init') {
      const p = m.paired;
      state = { name: W.deviceName(m.name, 'iPhone'), seed: isHex(m.seed, 32) ? m.seed : '',
        paired: p && isHex(p.pub, 32) && isHex(p.secret, 32) ? { pub: p.pub, secret: p.secret, name: W.deviceName(p.name, 'Agent Office') } : null };
      return start();
    }
    if (!client) return log(`${m.t} before init`);
    if (m.t === 'pair') {
      status('pairing');
      try {
        state.paired = await client.pair(m.url);
        emit({ t: 'paired', paired: state.paired });
      } catch (e) { status('unpaired'); log(`pair failed: ${e.message}`); }
    } else if (m.t === 'send') {
      const msg = m.msg;
      if (!msg || !SENDABLE.has(msg.t) || (msg.t === 'sess-open' && (!isId(msg.project) || (msg.sid !== undefined && !isId(msg.sid)) || (msg.agent !== undefined && !/^[a-z0-9]{1,40}$/.test(String(msg.agent)))))) return log(`refused to send ${msg?.t}`);
      if (msg.t.startsWith('ctl-') && !W.validateCtl(msg)) return log(`malformed ${msg.t}`);
      if (msg.t === 'ctl-board') {   // v3.181 cap 'ctl3': an older Mac would count it as an invalid message, so it is simply not sent
        const c = client;
        const caps = c.peerCaps || (c.conn ? await c.waitCaps(3000) : null);
        if (client === c && caps?.includes('ctl3')) return c.write(msg);
        return log(`ctl-board not sent: ${caps ? 'the desktop has no ctl3' : 'no hello from the desktop within 3s'}`);
      }
      if (msg.t === 'sess-older') {   // v3.207 cap 'sess-older': an older Mac would count it as invalid, so answer with an empty "outdated" page instead
        const c = client;
        const caps = c.peerCaps || (c.conn ? await c.waitCaps(3000) : null);
        if (client === c && caps?.includes('sess-older')) return c.write(msg);
        log(`sess-older not sent: ${caps ? 'the desktop has no sess-older' : 'no hello from the desktop within 3s'}`);
        return emit({ t: 'recv', msg: { t: 'sess-older-items', id: msg.id, rid: msg.rid, part: 0, last: true, items: [], head: 0, done: false, reason: 'outdated' } });
      }
      if (msg.t.startsWith('ctl-attach-')) {   // cap 'attach': an older Mac would count the frames as invalid messages, so tell the phone to ask for an update
        const c = client;
        const caps = c.peerCaps || (c.conn ? await c.waitCaps(3000) : null);
        if (client === c && caps?.includes('attach')) return c.write(msg);
        log(`${msg.t} not sent: ${caps ? 'the desktop has no attach' : 'no hello from the desktop within 3s'}`);
        if (msg.t === 'ctl-attach-begin') emit({ t: 'recv', msg: { t: 'ctl-ack', id: msg.id, op: 'attach', status: 'rejected', reason: 'outdated' } });
        return;
      }
      if (msg.t.startsWith('meet-')) {   // cap 'meetings': an older Mac or a non-macOS one would count the frames as invalid
        const c = client;
        const caps = c.peerCaps || (c.conn ? await c.waitCaps(3000) : null);
        if (client === c && caps?.includes('meetings')) return c.write(msg);
        log(`${msg.t} not sent: ${caps ? 'the desktop has no meetings' : 'no hello from the desktop within 3s'}`);
        return emit({ t: 'recv', msg: { t: 'meet-nack', id: msg.id, ok: false, reason: 'unsupported' } });
      }
      if (CTL2_ONLY.has(msg.t)) {
        // the connection reports 'online' before the desktop's hello: wait for it instead of reading "no caps yet" as "no ctl2"
        const c = client;
        const caps = c.peerCaps || (c.conn ? await c.waitCaps(3000) : null);
        if (client !== c) {
          // the client was replaced during the wait: fail the request visibly so the phone's spinner clears (ctl-proj has no ack)
          log(`${msg.t} dropped: the connection was replaced`);
          if (msg.t !== 'ctl-proj') emit({ t: 'recv', msg: { t: 'ctl-ack', id: msg.id, op: msg.t.slice(4), status: 'rejected', reason: 'failed' } });
          return;
        }
        if (caps?.includes('ctl2')) return c.write(msg);
        // v3.178: not sent; the app shows "Update Agent Office on your Mac". Also used when no hello came in time (logged).
        log(caps ? `${msg.t} not sent: the desktop has no ctl2` : `${msg.t} not sent: no hello from the desktop within 3s`);
        return emit({ t: 'recv', msg: { t: 'mac-outdated', of: msg.t } });
      }
      client.write(msg);
    } else if (m.t === 'refresh') {
      // v3.180: a repeat hello makes the desktop send its current view again (the Office list may have missed a push)
      client.write({ t: 'hello', v: 2, caps: [...W.CTL_CAPS, 'team'] });
    } else if (m.t === 'push-token') {
      if (!/^[0-9a-f]{32,400}$/i.test(String(m.token)) || !['sandbox', 'production'].includes(m.env)) return log('refused a malformed push-token');
      push.token = String(m.token).toLowerCase(); push.env = m.env; push.off = false;
      await pushWrite({ t: 'push-token', token: push.token, env: push.env });
    } else if (m.t === 'push-off') {
      push.token = null; push.off = true;
      await pushWrite({ t: 'push-off' });
    } else if (m.t === 'app-state') {
      if (m.state !== 'foreground' && m.state !== 'background') return;
      push.appState = m.state;
      await pushWrite({ t: 'app-state', state: m.state });
    } else if (m.t === 'suspend') {
      // tell the desktop first: once the swarm is suspended nothing can be written
      push.appState = 'background';
      await Promise.race([pushWrite({ t: 'app-state', state: 'background' }), new Promise((r) => setTimeout(r, 1500))]);   // flushed before the swarm stops
      await client.swarm.suspend?.().catch?.(() => {});
      status('suspended');
    } else if (m.t === 'resume') {
      await client.resume();
      push.appState = 'foreground';
      pushWrite({ t: 'app-state', state: 'foreground' }).catch(() => {});
      status(client.conn ? 'online' : 'connecting');
    } else if (m.t === 'forget') {
      // tell the desktop to drop the push registration before the pairing is cleared
      if (client && state.paired) { push.token = null; push.off = true; await Promise.race([pushWrite({ t: 'push-off' }), new Promise((r) => setTimeout(r, 1500))]); }
      state.paired = null;
      await start();
    }
  }

  const reader = new W.LineReader((m) => { command(m).catch((e) => emit({ t: 'fatal', error: String(e?.stack || e) })); });
  return {
    push: (chunk) => reader.push(chunk),   // false: a frame over 64 KB (the caller drops the rest)
    command,
    destroy: async () => { if (client) await client.destroy().catch(() => {}); client = null; },
  };
}

module.exports = { createController, SENDABLE, CTL2_ONLY };
