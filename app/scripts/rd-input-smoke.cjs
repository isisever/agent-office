'use strict';
// Manual smoke: moves the mouse cursor in a small square on the primary display.
// Usage: node scripts/rd-input-smoke.cjs   (build the addon first: cd app/native/rd-input && npx node-gyp rebuild)
const native = require('../native/rd-input');
const { createInjector, accessibilityTrusted } = require('../src/rd-input');

if (!native) { console.error('rd-input addon is not built for this platform (see native/rd-input/README.md)'); process.exit(2); }
const trusted = accessibilityTrusted(native, true);
console.log('accessibility trusted:', trusted);
if (!trusted) { console.error('NOT GRANTED: allow your terminal/Electron app in System Settings > Privacy & Security > Accessibility, then rerun.'); process.exit(3); }
const display = { x: 0, y: 0, w: Number(process.env.RD_W) || 1440, h: Number(process.env.RD_H) || 900 };
const inj = createInjector({ native, getDisplay: () => display });
const steps = [[0.3, 0.3], [0.6, 0.3], [0.6, 0.6], [0.3, 0.6], [0.5, 0.5]];
let i = 0;
const t = setInterval(() => {
  if (i >= steps.length) { clearInterval(t); console.log('done'); return; }
  const [fx, fy] = steps[i++];
  inj.handle({ k: 'move', x: Math.round(fx * 65535), y: Math.round(fy * 65535) });
  console.log('moved to', fx, fy);
}, 300);
