// Detects "the account's Claude login has expired" errors shown in a chat, so the chat can start the sign-in at once.
// Pure: no Electron, no I/O (tested with node --test).

const PATTERNS = [
  /failed to authenticate/i,
  /reached its time limit/i,
  /cannot be renewed/i,
  /claude (?:auth )?login/i,
  /claude setup-token/i,
  /oauth token (?:has )?expired/i,
  /token (?:has )?expired/i,
  /authentication_error/i,
  /please run \/login/i,
  /invalid api key/i,
  /oauth token.{0,40}revoked/i,
  /token (?:has been )?revoked/i,
  /invalid authentication credentials/i,
  /\b401\b.*(?:unauthorized|authenticat|oauth|token)/i,
  /(?:unauthorized|authenticat|oauth|token).*\b401\b/i,
];

/** True when the error text means the login must be renewed by signing in again. */
export function isAuthExpiredError(text) {
  if (typeof text !== 'string' || !text || text.length > 4000) return false;
  return PATTERNS.some((re) => re.test(text));
}

/**
 * Decides whether a relogin starts: at most one per account while one is in flight, and one per error item.
 * @param {{ text: string, key?: string|number }} item the error item
 * @param {{ active: Set<string>, handled: Set<string> }} guard shared state; mutated when a login should start
 * @param {string} accountId
 * @returns {boolean} true when the caller should start the login now
 */
export function shouldStartRelogin(item, guard, accountId) {
  if (!accountId || !item || !isAuthExpiredError(item.text)) return false;
  const k = item.key !== undefined ? `${accountId}:${item.key}` : '';
  if (k && guard.handled.has(k)) return false;
  if (k) guard.handled.add(k);
  if (guard.active.has(accountId)) return false;
  guard.active.add(accountId);
  return true;
}

/**
 * Should this chat item start a sign-in? Only a live (arrived after the chat's first poll) error that matches, that the
 * session has not moved past, and whose account is not already signed in. History never triggers.
 * @param {{ kind?: string, text?: string }} item
 * @param {{ live: boolean, superseded?: boolean, authState?: string }} ctx
 */
export function shouldTriggerRelogin(item, { live, superseded = false, authState = '' }) {
  return Boolean(live) && !superseded && authState !== 'in' && item?.kind === 'error' && isAuthExpiredError(item.text);
}
