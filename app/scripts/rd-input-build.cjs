// Builds the remote desktop input addon (native/rd-input, N-API, node-gyp) for one platform and arch.
// Used by scripts/before-pack.cjs for every package build, and runnable by hand:
//   node scripts/rd-input-build.cjs [arm64|x64]      (default: this machine's arch)
// macOS: clang -arch cross-compiles both arm64 and x64 on either Mac. Windows: must run ON Windows (VS 2022 Build Tools
// "Desktop development with C++" + a Windows SDK + Python 3); see native/rd-input/README.md. Linux: not supported
// (the addon has no Linux implementation; the app runs without input injection there).
// N-API is ABI-stable, so a build against the Node headers loads in Electron without an electron-rebuild.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BIN = (appDir) => path.join(appDir, 'native', 'rd-input', 'build', 'Release', 'rd_input.node');

/** @returns {'built'|'skipped'} skipped = this host cannot build that platform (reason in the thrown-free result) */
function buildRdInput({ appDir = path.join(__dirname, '..'), platform = process.platform, arch = process.arch, run = execFileSync } = {}) {
  if (platform !== 'darwin' && platform !== 'win32') return { status: 'skipped', reason: `no rd-input implementation for ${platform}` };
  if (platform !== process.platform) return { status: 'skipped', reason: `rd-input for ${platform} must be built on ${platform}` };
  const dir = path.join(appDir, 'native', 'rd-input');
  const gyp = path.join(appDir, 'node_modules', '.bin', process.platform === 'win32' ? 'node-gyp.cmd' : 'node-gyp');
  if (!fs.existsSync(gyp)) throw new Error('rd-input: node-gyp missing (run npm install in app/)');
  fs.rmSync(path.join(dir, 'build'), { recursive: true, force: true });
  run(gyp, ['rebuild', `--arch=${arch}`], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
  if (!fs.existsSync(BIN(appDir))) throw new Error('rd-input: build produced no rd_input.node');
  return { status: 'built', file: BIN(appDir) };
}

module.exports = { buildRdInput, BIN };
if (require.main === module) {
  const r = buildRdInput({ arch: process.argv[2] || process.arch });
  console.log(r.status === 'built' ? `rd-input built: ${r.file}` : `rd-input skipped: ${r.reason}`);
}
