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

/**
 * The images kept by a composer: reads in flight, the ready ones, and the rule that nothing is added while a start is
 * running (so clearing after a successful start can never drop an image that was not sent).
 * @param {{ prepare: (f: any) => Promise<{ type: string, data: string } | null>, isBusy: () => boolean,
 *   onChange?: () => void, onNote?: (why: 'too-many-images' | 'image-type' | 'image-size' | 'busy') => void }} o
 */
export function createImageKeeper({ prepare, isBusy, onChange = () => {}, onNote = () => {} }) {
  /** @type {{ type: string, data: string }[]} */
  const items = [];
  /** @type {Promise<void>[]} */
  const reads = [];
  return {
    items,
    add(/** @type {any[]} */ files) {
      if (isBusy()) { onNote('busy'); return; }
      for (const f of files) {
        const verdict = imageVerdict(f, items.length + reads.length);
        if (verdict === 'too-many') { onNote('too-many-images'); break; }
        if (verdict === 'type') { onNote('image-type'); continue; }
        const job = prepare(f).then((im) => {
          if (!im) onNote('image-size');
          else if (items.length < MAX_IMAGES) { items.push(im); onChange(); }
        }).catch((err) => { console.error(err); onNote('image-type'); })
          .finally(() => { reads.splice(reads.indexOf(job), 1); });
        reads.push(job);
      }
    },
    /** Resolves when every paste that is still being read has landed. */
    async ready() { if (reads.length) await Promise.all(reads.slice()); },
    remove(/** @type {number} */ i) { items.splice(i, 1); onChange(); },
    clear() { items.length = 0; onChange(); },
  };
}
