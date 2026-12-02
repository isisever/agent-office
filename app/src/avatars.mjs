// Team member mascots: 8 original shapes (64x64 viewBox, two dot eyes) x 12 colors, as SVG markup. Pure.
export const MASCOT_SHAPES = ['blob', 'pebble', 'star', 'cloud', 'drop', 'bean', 'ghost', 'cube'];
export const MASCOT_COLORS = {
  coral: ['#ff8a75', '#c9503b'], amber: ['#ffc247', '#b8801a'], lime: ['#b5e04f', '#6f9a1c'], mint: ['#74e0b0', '#2f9c72'],
  teal: ['#3fc5c5', '#1f8585'], sky: ['#6cb8ff', '#2f78c4'], indigo: ['#8a8cff', '#4a4cc4'], violet: ['#b985ff', '#7b46c4'],
  pink: ['#ff8fc7', '#c4478a'], slate: ['#94a3b8', '#566478'], sand: ['#e2c9a0', '#9a7e52'], rose: ['#ff7a8f', '#c4364f'],
};
const BODY = {
  blob: 'M32 6C48 6 58 18 58 33C58 49 47 58 32 58C17 58 6 49 6 33C6 18 16 6 32 6Z',
  pebble: 'M14 16C24 4 46 6 54 20C62 34 54 54 36 58C18 62 4 46 6 32C7 25 10 20 14 16Z',
  star: 'M32 4L40 22L60 24L45 38L50 58L32 48L14 58L19 38L4 24L24 22Z',
  cloud: 'M18 52C8 52 4 42 10 35C8 26 16 20 24 22C28 12 44 12 48 22C58 22 62 34 56 40C60 48 54 52 46 52Z',
  drop: 'M32 4C40 18 56 30 56 42C56 53 46 60 32 60C18 60 8 53 8 42C8 30 24 18 32 4Z',
  bean: 'M20 8C34 2 54 10 56 28C58 44 44 48 38 54C30 62 10 60 8 42C6 28 8 14 20 8Z',
  ghost: 'M10 58L10 28C10 14 20 6 32 6C44 6 54 14 54 28L54 58L46 50L39 58L32 50L25 58L18 50Z',
  cube: 'M12 8L52 8C56 8 58 10 58 14L58 50C58 54 56 56 52 56L12 56C8 56 6 54 6 50L6 14C6 10 8 8 12 8Z',
};
// eyes sit a little lower for the shapes whose body is top-light
const EYE_Y = { star: 34, cloud: 36, drop: 42, ghost: 28, cube: 28 };

/** An avatar spec → SVG markup for a mascot, or '' for anything else. */
export function mascotSvg(spec, size = 36) {
  const body = BODY[spec?.shape];
  const col = MASCOT_COLORS[spec?.color];
  if (!body || !col) return '';
  const y = EYE_Y[spec.shape] ?? 32;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true">`
    + `<path d="${body}" fill="${col[0]}" stroke="${col[1]}" stroke-width="2.5" stroke-linejoin="round"/>`
    + `<circle cx="24" cy="${y}" r="3.4" fill="#1b1b1f"/><circle cx="40" cy="${y}" r="3.4" fill="#1b1b1f"/>`
    + `<path d="M26 ${y + 9}Q32 ${y + 14} 38 ${y + 9}" fill="none" stroke="#1b1b1f" stroke-width="2.2" stroke-linecap="round"/></svg>`;
}
