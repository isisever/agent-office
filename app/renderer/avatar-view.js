// Team member avatars in the renderer: a mascot (SVG), a stored photo (loaded by hash) or the initials fallback.
import { mascotSvg, MASCOT_SHAPES, MASCOT_COLORS } from '../src/avatars.mjs';

const photoCache = new Map();

/** The stored photo's data URL ('' when gone), cached per hash. */
function photoUrl(hash) {
  if (!photoCache.has(hash)) photoCache.set(hash, Promise.resolve(window.agentOffice?.staff?.avatarData?.(hash)).then((u) => u || '').catch(() => ''));
  return photoCache.get(hash);
}

/**
 * Fills `box` with the member's avatar; `fallback` (the initials) shows when there is no avatar or the photo file is gone.
 * @param {HTMLElement} box @param {any} avatar @param {string | null} fallback @param {number} [size]
 */
export function fillAvatar(box, avatar, fallback, size = 34) {
  if (fallback != null) box.textContent = fallback;
  if (avatar?.kind === 'mascot') {
    const svg = mascotSvg(avatar, size);
    if (svg) { box.textContent = ''; box.innerHTML = svg; box.classList.add('has-avatar'); }
  } else if (avatar?.kind === 'photo') {
    photoUrl(avatar.hash).then((url) => {
      if (!url) return;
      const img = document.createElement('img');
      img.src = url; img.alt = ''; img.width = size; img.height = size;
      box.textContent = ''; box.append(img); box.classList.add('has-avatar');
    });
  }
}

const imgCache = new Map();
/** A drawable image of the avatar for canvas use (null until loaded or when there is none). */
export function avatarImage(avatar) {
  if (!avatar) return null;
  const key = avatar.kind === 'photo' ? `p:${avatar.hash}` : `m:${avatar.shape}:${avatar.color}`;
  if (imgCache.has(key)) return imgCache.get(key);
  imgCache.set(key, null);
  const load = (src) => { const img = new Image(); img.onload = () => imgCache.set(key, img); img.src = src; };
  if (avatar.kind === 'mascot') { const svg = mascotSvg(avatar, 64); if (svg) load(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`); }
  else photoUrl(avatar.hash).then((u) => { if (u) load(u); });
  return null;
}

/**
 * The avatar picker of the member editor: a shape grid, a color row, Upload photo and Remove. `state.avatar` is the
 * current choice (null = initials); the caller reads it when saving.
 * @param {{ h: Function, t: any, state: { avatar: any }, initials: string }} c
 */
export function avatarPicker({ h, t, state, initials }) {
  const preview = h('span', { class: 'sb-avatar-preview' });
  const grid = h('div', { class: 'sb-avatar-grid' });
  const colors = h('div', { class: 'sb-avatar-colors' });
  const err = h('span', { class: 'sb-field-hint', hidden: true }, t('staff.avatarFailed'));
  const redraw = () => {
    fillAvatar(preview, state.avatar, initials, 44);
    const cur = state.avatar?.kind === 'mascot' ? state.avatar : { shape: 'blob', color: 'sky' };
    grid.replaceChildren(...MASCOT_SHAPES.map((shape) => {
      const b = h('button', { type: 'button', class: `sb-avatar-cell${state.avatar?.kind === 'mascot' && cur.shape === shape ? ' on' : ''}`, onclick: () => { state.avatar = { kind: 'mascot', shape, color: cur.color }; redraw(); } });
      b.innerHTML = mascotSvg({ shape, color: cur.color }, 34);
      return b;
    }));
    colors.replaceChildren(...Object.keys(MASCOT_COLORS).map((color) => h('button', {
      type: 'button', class: `sb-avatar-swatch${state.avatar?.kind === 'mascot' && cur.color === color ? ' on' : ''}`, title: color, style: `background:${MASCOT_COLORS[color][0]}`,
      onclick: () => { state.avatar = { kind: 'mascot', shape: cur.shape, color }; redraw(); },
    })));
  };
  const upload = h('button', { type: 'button', class: 'sb-btn', onclick: async () => {
    const r = await window.agentOffice?.staff?.avatarPick?.();
    err.hidden = !r || r.ok || r.error === 'canceled';
    if (r?.ok) { state.avatar = { kind: 'photo', hash: r.hash }; redraw(); }
  } }, t('staff.avatarUpload'));
  const remove = h('button', { type: 'button', class: 'sb-btn', onclick: () => { state.avatar = null; err.hidden = true; redraw(); } }, t('staff.avatarRemove'));
  redraw();
  return h('div', { class: 'sb-avatar-picker' }, h('div', { class: 'sb-avatar-top' }, preview, upload, remove), grid, colors, err);
}
