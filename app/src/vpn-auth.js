'use strict';
// Per-profile login mode for clients that show their own credential fields (GlobalProtect). Pure and injectable.
//   saved         the client keeps the login (or uses SAML in a browser): nothing is asked here
//   password      ask the person for the password (secure card), fill the client's password field
//   password-otp  password and the one-time code are ONE field: password + code, concatenated in memory only
//   otp           the client keeps the password and asks a separate one-time code
// A secret goes only to the client's input through the adapter's stdin. It is never put in argv, a log, settings or a
// test fixture. A remembered password is opt-in and lives only in an injected sealed store (Electron safeStorage).
const AUTH_MODES = ['saved', 'password', 'password-otp', 'otp'];
const PW_MAX = 256;
const OTP_RE = /^\d{4,10}$/;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** Stored per-profile modes -> { [profileId]: mode } (unknown modes dropped; no secret is ever stored here). */
function normalizeAuth(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    const mode = isObj(v) ? v.mode : v;
    if (typeof id === 'string' && id && id.length <= 290 && AUTH_MODES.includes(mode) && mode !== 'saved') out[id] = mode;
  }
  return out;
}
const authModeOf = (raw, id) => normalizeAuth(raw)[id] || 'saved';
function withAuthMode(raw, id, mode) {
  const all = normalizeAuth(raw);
  if (AUTH_MODES.includes(mode) && mode !== 'saved') all[id] = mode; else delete all[id];
  return all;
}
/** A password is one non-empty line; a code is 4-10 digits. */
const validPassword = (v) => typeof v === 'string' && v.length > 0 && v.length <= PW_MAX && !/[\r\n\0]/.test(v);
const validOtp = (v) => typeof v === 'string' && OTP_RE.test(v);

/**
 * The password of a profile: the remembered one (sealed store) or, when none, the secure card (with a Remember box when a
 * store exists). Resolves { ok:true, pw } | { ok:false, error }. The secret only travels in the returned object.
 */
async function obtainPassword(p, deps, info = {}) {
  let pw = null;
  try { pw = deps.secrets ? await deps.secrets.load(p.id) : null; } catch { pw = null; }
  if (validPassword(pw)) return { ok: true, pw };
  const r = await deps.broker.askCode({ profile: p, tab: deps.tab, info, kind: 'password', canRemember: Boolean(deps.secrets) });
  if (r.status !== 'ok') return { ok: false, error: `${p.id}: ${r.status}` };
  pw = r.code;
  if (r.remember && deps.secrets && validPassword(pw)) { try { await deps.secrets.save(p.id, pw); } catch { /* not remembered */ } }
  return { ok: true, pw };
}
/**
 * Runs the login of one profile after the client asked for credentials. deps:
 *   broker.askCode({ profile, tab, info, kind: 'password'|'code', canRemember }) -> { status, code, remember }
 *   secrets: { load(id), save(id, pw), remove(id) } | null   (sealed store; null/failing = no remembering)
 *   otpFor(profile) -> Promise<string|null>                  (stored authenticator account, optional)
 * adapter: { fill(name, secret) }. Returns { ok:true } | { ok:false, error }. Only statuses are ever returned.
 */
async function login(p, mode, adapter, deps, info = {}) {
  if (mode === 'saved') return { ok: true, skipped: true };
  let pw = null, otp = null, secret = null;
  try {
    if (mode === 'password' || mode === 'password-otp') {
      const g = await obtainPassword(p, deps, info);
      if (!g.ok) return g;
      pw = g.pw;
    }
    if (mode === 'otp' || mode === 'password-otp') {
      otp = deps.otpFor ? await deps.otpFor(p).catch(() => null) : null;
      if (!validOtp(otp)) {
        const r = await deps.broker.askCode({ profile: p, tab: deps.tab, info, kind: 'code' });
        if (r.status !== 'ok') return { ok: false, error: `${p.id}: ${r.status}` };
        otp = r.code;
      }
    }
    secret = mode === 'otp' ? otp : (mode === 'password' ? pw : `${pw}${otp}`);
    await adapter.fill(p.name, secret);
    return { ok: true };
  } finally { pw = null; otp = null; secret = null; }
}
/** Forget a remembered password (a wrong password must not be retried forever). */
async function forget(p, deps) { try { await deps.secrets?.remove(p.id); } catch { /* nothing stored */ } }

module.exports = { AUTH_MODES, PW_MAX, normalizeAuth, authModeOf, withAuthMode, validPassword, validOtp, obtainPassword, login, forget };
