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

module.exports = { createSeal, trusted };
