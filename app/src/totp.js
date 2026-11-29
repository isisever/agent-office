'use strict';
// RFC 6238 TOTP, base32, otpauth:// and Google Authenticator's otpauth-migration:// export. Pure functions on node crypto;
// no secret is ever logged here and error messages never contain one.

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALGOS = { SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };
const SECRET_MAX = 256;   // bytes

/** Decodes base32 (RFC 4648; case, spaces, dashes and padding ignored) → Buffer. Throws on a bad character. */
function base32Decode(text) {
  const s = String(text || '').toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!s) throw new Error('empty key');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('the key is not valid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 0xff); value &= (1 << bits) - 1; }
  }
  if (!out.length) throw new Error('the key is too short');
  return Buffer.from(out);
}
const base32Encode = (buf) => {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out += B32[(value >>> bits) & 31]; value &= (1 << bits) - 1; } }
  if (bits) out += B32[(value << (5 - bits)) & 31];
  return out;
};

/** The TOTP code. opts: { algorithm 'SHA1'|'SHA256'|'SHA512', digits 6|8, period 30|60, time (ms) }. @param {Buffer} secret */
function totp(secret, opts = {}) {
  const algo = ALGOS[String(opts.algorithm || 'SHA1').toUpperCase()];
  if (!algo) throw new Error('unsupported algorithm');
  const digits = opts.digits === undefined ? 6 : Number(opts.digits);
  const period = opts.period === undefined ? 30 : Number(opts.period);
  if (digits !== 6 && digits !== 8) throw new Error('digits must be 6 or 8');
  if (!(period >= 1 && period <= 3600)) throw new Error('bad period');
  const time = opts.time === undefined ? Date.now() : Number(opts.time);
  const counter = Math.floor(time / 1000 / period);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = crypto.createHmac(algo, secret).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
/** Seconds until the current code changes. */
const remaining = (period = 30, time = Date.now()) => period - (Math.floor(time / 1000) % period);

// eslint-disable-next-line no-control-regex
const cleanText = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
function normalize(p) {
  const algorithm = String(p.algorithm || 'SHA1').toUpperCase();
  if (!ALGOS[algorithm]) throw new Error(`unsupported algorithm ${cleanText(algorithm, 12)}`);
  const digits = Number(p.digits || 6), period = Number(p.period || 30);
  if (digits !== 6 && digits !== 8) throw new Error('only 6 or 8 digit codes are supported');
  if (period !== 30 && period !== 60) throw new Error('only 30 or 60 second codes are supported');
  if (!p.secret || !p.secret.length || p.secret.length > SECRET_MAX) throw new Error('bad key length');
  return { secret: p.secret, issuer: cleanText(p.issuer, 80), label: cleanText(p.label, 120), algorithm, digits, period };
}

/** otpauth://totp/Issuer:label?secret=...&issuer=...&algorithm=...&digits=...&period=... → { secret: Buffer, issuer, label, algorithm, digits, period } */
function parseOtpauth(uri) {
  let u;
  try { u = new URL(String(uri).trim()); } catch { throw new Error('not a valid otpauth:// link'); }
  if (u.protocol !== 'otpauth:') throw new Error('not an otpauth:// link');
  const type = u.hostname.toLowerCase();
  if (type === 'hotp') throw new Error('counter-based (HOTP) accounts are not supported, only time-based (TOTP)');
  if (type !== 'totp') throw new Error('unknown otpauth type');
  let path = u.pathname.replace(/^\//, '');
  try { path = decodeURIComponent(path); } catch { /* keep the raw path */ }
  let issuer = u.searchParams.get('issuer') || '', label = path;
  const i = path.indexOf(':');
  if (i >= 0) { if (!issuer) issuer = path.slice(0, i); label = path.slice(i + 1); }
  return normalize({
    secret: base32Decode(u.searchParams.get('secret') || ''), issuer, label: label.trim(),
    algorithm: u.searchParams.get('algorithm') || 'SHA1', digits: u.searchParams.get('digits') || 6, period: u.searchParams.get('period') || 30,
  });
}

// ---- minimal protobuf reader (varint and length-delimited fields only)
function readVarint(buf, pos) {
  let v = 0, shift = 0;
  for (;;) {
    if (pos >= buf.length || shift > 56) throw new Error('bad export data');
    const b = buf[pos++];
    v += (b & 0x7f) * 2 ** shift; shift += 7;
    if (!(b & 0x80)) return [v, pos];
  }
}
/** → [{ field, wire, value (number | Buffer) }] */
function readFields(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    let tag; [tag, pos] = readVarint(buf, pos);
    const field = Math.floor(tag / 8), wire = tag % 8;
    if (wire === 0) { let v; [v, pos] = readVarint(buf, pos); out.push({ field, wire, value: v }); }
    else if (wire === 2) {
      let len; [len, pos] = readVarint(buf, pos);
      if (pos + len > buf.length) throw new Error('bad export data');
      out.push({ field, wire, value: buf.subarray(pos, pos + len) }); pos += len;
    } else if (wire === 1) { pos += 8; } else if (wire === 5) { pos += 4; } else throw new Error('bad export data');
    if (pos > buf.length) throw new Error('bad export data');
  }
  return out;
}
const MIG_ALGO = { 0: 'SHA1', 1: 'SHA1', 2: 'SHA256', 3: 'SHA512' };

/** otpauth-migration://offline?data=<base64 MigrationPayload> → { accounts: [...as parseOtpauth], skipped: [reason] }. HOTP and MD5 entries are skipped with a reason. */
function parseMigration(uri) {
  let u;
  try { u = new URL(String(uri).trim()); } catch { throw new Error('not a valid otpauth-migration:// link'); }
  if (u.protocol !== 'otpauth-migration:') throw new Error('not an otpauth-migration:// link');
  const data = u.searchParams.get('data');
  if (!data) throw new Error('the export link has no data');
  const buf = Buffer.from(data.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const accounts = [], skipped = [];
  for (const f of readFields(buf)) {
    if (f.field !== 1 || f.wire !== 2) continue;
    const p = { secret: Buffer.alloc(0), name: '', issuer: '', algo: 1, digits: 1, type: 2 };
    for (const g of readFields(f.value)) {
      if (g.field === 1 && g.wire === 2) p.secret = Buffer.from(g.value);
      else if (g.field === 2 && g.wire === 2) p.name = g.value.toString('utf8');
      else if (g.field === 3 && g.wire === 2) p.issuer = g.value.toString('utf8');
      else if (g.field === 4 && g.wire === 0) p.algo = g.value;
      else if (g.field === 5 && g.wire === 0) p.digits = g.value;
      else if (g.field === 6 && g.wire === 0) p.type = g.value;
    }
    const name = cleanText(p.name, 60) || 'account';
    if (p.type === 1) { skipped.push(`${name}: counter-based (HOTP) accounts are not supported`); continue; }
    if (!MIG_ALGO[p.algo]) { skipped.push(`${name}: unsupported algorithm`); continue; }
    let label = p.name; const i = label.indexOf(':');
    if (i >= 0) label = label.slice(i + 1);
    try { accounts.push(normalize({ secret: p.secret, issuer: p.issuer || (i >= 0 ? p.name.slice(0, i) : ''), label: label.trim(), algorithm: MIG_ALGO[p.algo], digits: p.digits === 2 ? 8 : 6, period: 30 })); }
    catch (e) { skipped.push(`${name}: ${e.message}`); }
  }
  if (!accounts.length && !skipped.length) throw new Error('the export holds no accounts');
  return { accounts, skipped };
}

/** Anything the person pastes: otpauth://, otpauth-migration://, or a bare base32 key → { accounts, skipped }. */
function parseInput(text) {
  const s = String(text || '').trim();
  if (!s) throw new Error('nothing to add');
  if (/^otpauth-migration:/i.test(s)) return parseMigration(s);
  if (/^otpauth:/i.test(s)) return { accounts: [parseOtpauth(s)], skipped: [] };
  return { accounts: [normalize({ secret: base32Decode(s), issuer: '', label: '', algorithm: 'SHA1', digits: 6, period: 30 })], skipped: [] };
}

module.exports = { base32Decode, base32Encode, totp, remaining, parseOtpauth, parseMigration, parseInput, readFields };
