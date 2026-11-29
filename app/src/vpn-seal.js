'use strict';
// Tamper seal for the settings that gate secrets (VPN consent, per-profile MFA mode, Touch ID flags). state.json is plain JSON
// that a Full-access agent can edit, so these values carry an HMAC made with a key held in the OS keychain (safeStorage).
// A missing or wrong seal means "not trusted": consent is dropped, the MFA mode falls back to "ask", Touch ID stays on.
// getKey() -> Buffer | null is called lazily (only when a seal is made or checked), so startup never touches the keychain.
const crypto = require('node:crypto');

function createSeal(getKey) {
  const mac = (kind, value) => {
    const key = getKey();
    if (!key) return '';
    return crypto.createHmac('sha256', key).update(`${kind}\n${JSON.stringify(value)}`).digest('hex');
  };
  const sign = (kind, value) => mac(kind, value);
  const verify = (kind, value, given) => {
    const want = mac(kind, value);
    if (!want || typeof given !== 'string' || given.length !== want.length) return false;
    return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(given));
  };
  return { sign, verify };
}

/** Stored { value, mac } -> value when the seal holds, otherwise `fallback`. An empty value needs no seal. */
function trusted(seal, kind, value, given, fallback, isEmpty) {
  if (isEmpty(value)) return fallback;
  return seal.verify(kind, value, given) ? value : fallback;
}

/** Canonical form of the authenticator metadata that gates secrets: the account link and the Touch ID flag of EVERY account. */
const metaKey = (list) => list.map((m) => [m.id, m.vpnProfile || '', m.requireTouchId ? 1 : 0]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
/** A non-empty account list whose seal does not hold (edited state.json, no key) reads as Touch ID on and unlinked for every account. */
function guardMeta(seal, list, mac) {
  if (!list.length || seal.verify('authmeta', metaKey(list), mac)) return list;
  return list.map((m) => ({ ...m, requireTouchId: true, vpnProfile: '' }));
}
const signMeta = (seal, list) => (list.length ? seal.sign('authmeta', metaKey(list)) : '');

/**
 * Recovery after a lost seal key or an edited list: once the person has passed owner verification (Touch ID), the locked list
 * (Touch ID on, unlinked) is sealed again with the current key. Returns { list, mac } to store, or null when the seal already holds.
 */
function resealMeta(seal, list, mac) {
  if (!list.length || seal.verify('authmeta', metaKey(list), mac)) return null;
  const locked = guardMeta(seal, list, mac);
  const next = signMeta(seal, locked);
  return next ? { list: locked, mac: next } : null;
}

module.exports = { createSeal, trusted, guardMeta, signMeta, resealMeta };
