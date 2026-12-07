// Images pasted into Studio's start composer (before a session exists). They are kept in the composer and go out with
// the first message: the same limits and the same { type, data } shape as the chat input (renderer/chat.js, v3.109).
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGES = 5;
export const B64_MAX = 5 * 1024 * 1024;   // the API's limit, on the base64 text (main checks the same)
export const EDGE_MAX = 8000;             // the API's largest side

/** The image files of a paste event's clipboard files (anything else is left to the textarea's own paste). */
/** @template {{ type?: string }} T @param {ArrayLike<T> | Iterable<T> | undefined | null} files @returns {T[]} */
export function pastedImageFiles(files) {
  return [...(/** @type {Iterable<T>} */ (files || []))].filter((f) => String(f?.type || '').startsWith('image/'));
}

/** What to do with a pasted file given how many images are kept or still being read. → 'add' | 'too-many' | 'type' */
export function imageVerdict(/** @type {{ type?: string }} */ file, /** @type {number} */ held) {
  if (held >= MAX_IMAGES) return 'too-many';
  return IMAGE_TYPES.includes(String(file?.type)) ? 'add' : 'type';
}

/** A start can go out with text, images, or both. */
export const canStart = (/** @type {string} */ text, /** @type {number} */ imageCount) => Boolean(String(text || '').trim()) || imageCount > 0;
