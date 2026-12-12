// Builds native/ocr/ao-ocr.swift into native/ocr/build/ao-ocr (macOS only; Apple Vision text recognition for the
// Meetings screen-text feature). Universal (arm64 + x86_64) so one binary serves both mac packages.
// Usage: node scripts/ocr-build.cjs        or require('./ocr-build.cjs').buildOcr({ appDir, platform })
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

/** @param {{ appDir?: string, platform?: string }} [o] @returns {{ status: 'built'|'skipped', reason?: string, file?: string }} */
function buildOcr({ appDir = path.join(__dirname, '..'), platform = process.platform } = {}) {
  if (platform !== 'darwin') return { status: 'skipped', reason: `ao-ocr is macOS only (${platform})` };
  if (process.platform !== 'darwin') return { status: 'skipped', reason: 'ao-ocr needs a Mac host to build' };
  const src = path.join(appDir, 'native', 'ocr', 'ao-ocr.swift');
  const outDir = path.join(appDir, 'native', 'ocr', 'build');
  const out = path.join(outDir, 'ao-ocr');
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) return { status: 'built', file: out };
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ocr-'));
  try {
    const parts = ['arm64', 'x86_64'].map((arch) => {
      const f = path.join(tmp, arch);
      execFileSync('swiftc', ['-O', '-target', `${arch}-apple-macos11.0`, src, '-o', f], { stdio: 'inherit' });
      return f;
    });
    execFileSync('lipo', ['-create', ...parts, '-output', out]);
    fs.chmodSync(out, 0o755);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return { status: 'built', file: out };
}

module.exports = { buildOcr };
if (require.main === module) { const r = buildOcr(); console.log(r.status === 'built' ? `ao-ocr built: ${r.file}` : `ao-ocr skipped: ${r.reason}`); }
