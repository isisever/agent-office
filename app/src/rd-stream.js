'use strict';
// v3.212 The media/input plane of a remote desktop session: a single-use HyperDHT server with an ephemeral key pair on
// the controlled side, reachable only by the controlling device's long-term key and only with the session token the
// link handed over in rd-accept. Destroyed when the session ends. `dht` is injectable (tests use a testnet).
const crypto = require('crypto');
const { tokenProof, checkProof, FrameReader, packFrame } = require('./rd-core');

const HANDSHAKE_MS = 8000;
const TOKEN_MS = 30000;          // spec 3.7: the token is single use and valid for 30 s
const END_FRAME = 0x31;           // rd-core FRAME.END
const END_FLUSH_MS = 400;
const IDLE_MS = 30 * 60 * 1000;  // no frame from the controller for 30 min ends the session

/**
 * Frame writer for a socket plus the bytes handed to it that it has not yet flushed. The hyperdht secret-stream socket is
 * a streamx Duplex: it has no writableLength, but streamx keeps the unflushed byte count in _writableState.buffered.
 */
function frameWriter(sock) {
  return {
    send: (type, payload) => sock.write(packFrame(type, payload)),
    queued: () => Number(sock._writableState?.buffered ?? sock.writableLength) || 0,
  };
}

/** Controlled side. → { server: hex, token: hex, close() }. onStream(frames emitter) gets { send(type, payload), onFrame, close }. */
async function hostStream({ dht, controllerPub, onSession, onClose, onExpire, onIdle, onReject, tokenMs = TOKEN_MS, idleMs = IDLE_MS }) {
  const kp = dht.constructor.keyPair ? dht.constructor.keyPair(crypto.randomBytes(32)) : null;
  const token = crypto.randomBytes(32).toString('hex');
  const serverPub = kp.publicKey.toString('hex');
  let used = false;
  let dead = false;                 // token expired or session closed: no socket may authenticate any more
  const socks = new Set();
  // Tell the controller why we hang up (best effort), then close once the bytes are flushed.
  const ending = new Set();   // sockets already told why: a later destroy() must not cut the END frame off
  const endSock = (so, reason) => { if (ending.has(so)) return; ending.add(so); try { so.end(packFrame(END_FRAME, Buffer.from(JSON.stringify({ reason: String(reason) })))); } catch { /* gone */ } const t = setTimeout(() => { try { so.destroy(); } catch { /* gone */ } }, END_FLUSH_MS); t.unref?.(); };
  const server = dht.createServer({ firewall: (remotePublicKey) => used || !Buffer.from(remotePublicKey).equals(Buffer.from(controllerPub, 'hex')) });
  let expiry = setTimeout(() => { if (used) return; used = true; dead = true; for (const so of socks) so.destroy(); try { server.close().catch(() => {}); } catch { /* gone */ } onExpire?.(); }, tokenMs);
  expiry.unref?.();
  server.on('connection', (sock) => {
    if (used || dead) return sock.destroy();
    socks.add(sock);
    const reader = new FrameReader();
    let authed = false;
    const timer = setTimeout(() => { if (!authed) sock.destroy(); }, HANDSHAKE_MS);
    const handlers = [];
    let idle = null;
    const bump = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => { try { onIdle?.(); } catch { /* ignore */ } sock.destroy(); }, idleMs); idle.unref?.(); };
    sock.on('data', (chunk) => {
      try {
        if (ending.has(sock)) return;   // already rejected or told to go: ignore anything further
        if (authed) bump();
        if (!authed) {   // the first 32 bytes must be the proof; wrong or late = close (and the token is spent)
          if (dead || chunk.length < 32 || !checkProof(token, controllerPub, serverPub, chunk.subarray(0, 32))) { used = true; const why = dead ? 'token-expired' : chunk.length < 32 ? 'short-proof' : 'bad-proof'; try { onReject?.(why); } catch { /* ignore */ } return endSock(sock, 'auth'); }
          authed = true; used = true; clearTimeout(timer); clearTimeout(expiry); bump();
          const fw = frameWriter(sock);
          onSession({ send: fw.send, queued: fw.queued, onFrame: (fn) => handlers.push(fn), close: () => { if (!ending.has(sock)) sock.destroy(); }, end: (reason) => endSock(sock, reason) });
          chunk = chunk.subarray(32);
          if (!chunk.length) return;
        }
        for (const f of reader.push(chunk)) for (const fn of handlers) fn(f);
      } catch { sock.destroy(); }
    });
    sock.on('error', () => {});
    sock.on('close', () => { socks.delete(sock); clearTimeout(timer); if (idle) clearTimeout(idle); onClose?.(); });
  });
  await server.listen(kp);
  return { server: serverPub, token, close: (reason) => { clearTimeout(expiry); used = true; dead = true; for (const so of socks) { if (reason && reason !== 'user') endSock(so, reason); else so.destroy(); } return server.close().catch(() => {}); } };
}

/** Controlling side: connect with our link key pair, send the proof first. */
async function connectStream({ dht, keyPair, server, token }) {
  const sock = dht.connect(Buffer.from(server, 'hex'), { keyPair });
  await new Promise((res, rej) => { sock.once('open', res); sock.once('error', rej); sock.once('close', () => rej(new Error('closed'))); });
  sock.write(tokenProof(token, Buffer.from(keyPair.publicKey).toString('hex'), server));
  const reader = new FrameReader();
  const handlers = [];
  sock.on('data', (c) => { try { for (const f of reader.push(c)) for (const fn of handlers) fn(f); } catch { sock.destroy(); } });
  sock.on('error', () => {});
  return { send: (type, payload) => sock.write(packFrame(type, payload)), onFrame: (fn) => handlers.push(fn), onClose: (fn) => sock.on('close', fn), close: () => sock.destroy() };
}
module.exports = { hostStream, connectStream, frameWriter };
