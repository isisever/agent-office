import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../renderer/studio.css", import.meta.url)), "utf8");

// Token blocks: light is `body.studio {`, dark is the data-mode/data-studio-theme dark selector.
function block(startMarker) {
  const i = css.indexOf(startMarker);
  assert.ok(i >= 0, `block not found: ${startMarker}`);
  return css.slice(i, css.indexOf("\n}", i));
}
const themes = {
  light: block("body.studio {"),
  dark: block(':root[data-mode="dark"] body.studio:not([data-studio-theme="light"])'),
};

function parseColor(v) {
  v = v.trim();
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((o) => parseInt(m[1].slice(o, o + 2), 16)).concat(1);
  m = v.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)$/i);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  throw new Error(`unsupported colour: ${v}`);
}
const token = (b, name) => {
  const m = b.match(new RegExp(`${name}:\\s*([^;]+);`));
  assert.ok(m, `missing ${name}`);
  return parseColor(m[1]);
};
const over = (top, base) => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const [name, b] of Object.entries(themes)) {
  test(`--st-muted meets WCAG AA (4.5:1) on every surface in the ${name} theme`, () => {
    const muted = token(b, "--st-muted");
    const solid = ["--st-bg", "--st-side", "--st-raised", "--st-bubble", "--st-code-bg"].map((n) => [n, token(b, n)]);
    const surfaces = [...solid];
    for (const [n, c] of solid.slice(0, 3)) surfaces.push([`--st-select over ${n}`, over(token(b, "--st-select"), c)]);
    for (const [n, c] of surfaces) {
      const r = ratio(muted, c);
      assert.ok(r >= 4.5, `${name}: --st-muted on ${n} is ${r.toFixed(2)}:1 (< 4.5)`);
    }
  });
}
