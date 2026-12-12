// electron-builder beforePack hook (package.json build.beforePack; the Linux and Windows configs inherit it): every
// package gets node-pty built with the quit-crash define for the arch being packed (scripts/node-pty-patch.cjs),
// whatever the last npm install left behind. Strict: a failure here fails the build, so a release never ships the
// unpatched module. Windows: nothing to do (see node-pty-patch.cjs).
const path = require('node:path');
const NP = require('./node-pty-patch.cjs');
const { buildRdInput } = require('./rd-input-build.cjs');
const { buildOcr } = require('./ocr-build.cjs');

/** electron-builder's Arch enum (builder-util): ia32 = 0, x64 = 1, armv7l = 2, arm64 = 3, universal = 4 */
const ARCH = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'];

/**
 * npm installs only the sherpa-onnx platform package of the host, but one host packs both mac arches. Fetches the
 * package for the arch being packed (exact version of sherpa-onnx-node) into node_modules when it is missing.
 */
function ensureSherpa({ appDir, platform, arch }) {
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const name = `sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}`;
  const dest = path.join(appDir, 'node_modules', name);
  if (!fs.existsSync(path.join(appDir, 'node_modules', 'sherpa-onnx-node', 'package.json'))) return;
  if (fs.existsSync(path.join(dest, 'sherpa-onnx.node'))) return;
  const version = JSON.parse(fs.readFileSync(path.join(appDir, 'node_modules', 'sherpa-onnx-node', 'package.json'), 'utf8')).version;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sherpa-'));
  try {
    const file = execFileSync('npm', ['pack', `${name}@${version}`, '--silent', '--pack-destination', tmp], { cwd: tmp, encoding: 'utf8' }).trim().split('\n').pop();
    fs.mkdirSync(dest, { recursive: true });
    execFileSync('tar', ['-xzf', path.join(tmp, file), '-C', dest, '--strip-components=1']);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  if (!fs.existsSync(path.join(dest, 'sherpa-onnx.node'))) throw new Error(`${name} has no sherpa-onnx.node after install`);
}

/** @param {{ electronPlatformName: string, arch: number }} context */
module.exports = async function beforePack(context, { appDir = path.join(__dirname, '..'), ensure = NP.ensurePatched, buildRd = buildRdInput, sherpa = ensureSherpa, ocr = buildOcr } = {}) {
  const platform = context.electronPlatformName;
  const arch = ARCH[context.arch];
  // Remote desktop input addon, built for the arch being packed. Skipped (with a warning) when this host cannot build
  // that platform, e.g. packing Windows on a Mac; set AO_RD_STRICT=1 on release machines to make that an error.
  if (arch && arch !== 'universal') {
    const r = buildRd({ appDir, platform, arch });
    if (r.status === 'skipped') {
      if (process.env.AO_RD_STRICT === '1') throw new Error(`rd-input: ${r.reason}`);
      console.warn(`rd-input: ${r.reason} (remote control input will be unavailable in this package)`);
    }
  }
  if (arch && arch !== 'universal') sherpa({ appDir, platform, arch });
  // Apple Vision OCR helper for the Meetings screen text (universal binary, shipped as Resources/ocr/ao-ocr). A mac
  // package without it fails the after-pack gate; other platforms skip it.
  if (platform === 'darwin') {
    const o = ocr({ appDir, platform });
    if (o.status === 'skipped') throw new Error(`ao-ocr: ${o.reason}`);
  }
  if (platform !== 'darwin' && platform !== 'linux') return;
  if (!arch || arch === 'universal') throw new Error(`node-pty patch: cannot pack ${platform} arch ${context.arch}`);
  ensure({ appDir, platform, arch });
  const ptyDir = path.join(appDir, 'node_modules', 'node-pty');
  if (!NP.isPatched(ptyDir, platform, arch)) throw new Error(`node-pty for ${platform}-${arch} is not built with ${NP.DEFINE}`);
};
