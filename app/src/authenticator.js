'use strict';
// The built-in authenticator: account metadata lives in settings (no secret), the secret only in the sealed token store
// (Electron safeStorage, i.e. the OS keychain). deps: { store: { save(id, text) -> bool, load(id), remove(id) },
// getMeta() -> list, setMeta(list), verify?(meta) -> Promise<bool> (Touch ID), now?(), newId?() }.

const crypto = require('crypto');
const T = require('./totp.js');

// eslint-disable-next-line no-control-regex
const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
/** The stored metadata list → sanitized entries; unknown keys (a stray `secret` included) are dropped. */
function normalizeMeta(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(), out = [];
  for (const m of raw) {
    if (!m || typeof m.id !== 'string' || !/^[\w-]{1,40}$/.test(m.id) || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      id: m.id, issuer: clean(m.issuer, 80), label: clean(m.label, 120),
      algorithm: ['SHA1', 'SHA256', 'SHA512'].includes(m.algorithm) ? m.algorithm : 'SHA1',
      digits: m.digits === 8 ? 8 : 6, period: m.period === 60 ? 60 : 30,
      vpnProfile: clean(m.vpnProfile, 100), requireTouchId: m.requireTouchId === true,
    });
  }
  return out;
}

function createAuthenticator(deps) {
  const now = deps.now || Date.now;
  const newId = deps.newId || (() => crypto.randomBytes(8).toString('hex'));
  const meta = () => normalizeMeta(deps.getMeta());
  const secretOf = (id) => { const s = deps.store.load(id); if (!s) throw new Error('the key of this account cannot be read (keychain locked or missing)'); return T.base32Decode(s); };
  const codeOf = (m) => T.totp(secretOf(m.id), { algorithm: m.algorithm, digits: m.digits, period: m.period, time: now() });
  return {
    /** Rows for the UI: metadata, the live code (null while Touch ID is required) and the seconds left. Never a secret. */
    list() {
      return meta().map((m) => {
        let code = null, error = '';
        if (!m.requireTouchId) { try { code = codeOf(m); } catch (e) { error = e.message; } }
        return { ...m, code, error, remaining: T.remaining(m.period, now()) };
      });
    },
    /** Adds every account in the pasted text. → { added: n, skipped: [reason] } */
    add(text) {
      const { accounts, skipped } = T.parseInput(text);
      const list = meta();
      let added = 0;
      for (const a of accounts) {
        const id = newId();
        if (!deps.store.save(id, T.base32Encode(a.secret))) { skipped.push(`${a.issuer || a.label || 'account'}: the keychain could not store the key`); continue; }
        list.push({ id, issuer: a.issuer, label: a.label, algorithm: a.algorithm, digits: a.digits, period: a.period, vpnProfile: '', requireTouchId: false });
        added++;
      }
      deps.setMeta(list);
      return { added, skipped };
    },
    remove(id) { deps.store.remove(id); deps.setMeta(meta().filter((m) => m.id !== id)); },
    /** Links an account to a VPN profile id ('' unlinks; one profile has at most one account) and sets Touch ID. */
    async update(id, patch) {
      // Turning Touch ID off is a weaker setting: the person must pass it once (an agent cannot downgrade the gate).
      const cur = meta().find((m) => m.id === id);
      if (cur && cur.requireTouchId && patch.requireTouchId !== undefined && patch.requireTouchId !== true && !(deps.verify && await deps.verify(cur))) throw new Error('not authorized');
      const link = patch.vpnProfile !== undefined ? clean(patch.vpnProfile, 100) : undefined;
      deps.setMeta(meta().map((m) => {
        if (m.id === id) return { ...m, ...(link !== undefined ? { vpnProfile: link } : {}), ...(patch.requireTouchId !== undefined ? { requireTouchId: patch.requireTouchId === true } : {}) };
        return link && m.vpnProfile === link ? { ...m, vpnProfile: '' } : m;
      }));
    },
    /** The code of one account for the person (the Touch ID gate applies). */
    async code(id) {
      const m = meta().find((x) => x.id === id);
      if (!m) throw new Error('unknown account');
      if (m.requireTouchId && !(deps.verify && await deps.verify(m))) throw new Error('not authorized');
      return { code: codeOf(m), remaining: T.remaining(m.period, now()) };
    },
    /** The code of the account linked to a VPN profile id, or null when none is linked. Touch ID applies. */
    async codeFor(profileId) {
      const m = meta().find((x) => x.vpnProfile && x.vpnProfile === profileId);
      if (!m) return null;
      if (m.requireTouchId && !(deps.verify && await deps.verify(m))) throw new Error('not authorized');
      return codeOf(m);
    },
  };
}

module.exports = { createAuthenticator, normalizeMeta };
