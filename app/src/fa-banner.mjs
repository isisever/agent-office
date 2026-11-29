// One-time "Full access is on" banner: shown the first time Full access is turned on in a chat, never again for that
// chat (reload, switching away and back). The "shown" set lives in localStorage, keyed by the chat id.

export const FULL_ACCESS_MODE = 'bypassPermissions';
export const STORE_KEY = 'ao.fullAccessBannerShown';

/** @param {string} mode the mode that was just applied; @param {string} chatId; @param {string[]} shown chat ids already told */
export function shouldShowFullAccessBanner(mode, chatId, shown) {
  return mode === FULL_ACCESS_MODE && !!chatId && !(Array.isArray(shown) && shown.includes(chatId));
}

/** @param {string[]} shown @param {string} chatId */
export function markShown(shown, chatId) {
  const list = Array.isArray(shown) ? shown : [];
  return list.includes(chatId) ? list : [...list, chatId].slice(-500);
}

/** @param {{ getItem(k: string): string | null } | null | undefined} store */
export function readShown(store) {
  try { const v = JSON.parse(store?.getItem(STORE_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
