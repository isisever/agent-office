// Verifies a built remote desktop input addon: the file exists, its binary header matches the wanted platform and
// arch, and (when the arch is this machine's) it loads and exposes the injection functions.
//   node scripts/rd-input-verify.cjs <darwin|win32> <arm64|x64> [file]
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_FILE = path.join(__dirname, '..', 'native', 'rd-input', 'build', 'Release', 'rd_input.node');
const REQUIRED = ['move', 'button', 'wheel', 'key'];

/** @returns {{ platform: string, arch: string } | null} from the Mach-O (thin) or PE header; null when unrecognised */
function detectBinary(buf) {
  if (buf.length < 64) return null;
  if (buf.readUInt32LE(0) === 0xfeedfacf) {   // 64-bit Mach-O, little endian
    const cpu = buf.readUInt32LE(4);
    return { platform: 'darwin', arch: cpu === 0x0100000c ? 'arm64' : cpu === 0x01000007 ? 'x64' : `cpu-${cpu.toString(16)}` };
  }
  if (buf[0] === 0x4d && buf[1] === 0x5a) {   // 'MZ'
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 6 > buf.length || buf.readUInt32LE(pe) !== 0x00004550) return null;
    const m = buf.readUInt16LE(pe + 4);
    return { platform: 'win32', arch: m === 0x8664 ? 'x64' : m === 0xaa64 ? 'arm64' : m === 0x14c ? 'ia32' : `machine-${m.toString(16)}` };
  }
  return null;
}

/** Throws with a clear message on any mismatch. */
function verify({ platform, arch, file = DEFAULT_FILE, load = require }) {
  if (!fs.existsSync(file)) throw new Error(`rd_input.node missing: ${file}`);
  const found = detectBinary(fs.readFileSync(file));
  if (!found) throw new Error(`rd_input.node is not a Mach-O or PE binary: ${file}`);
  if (found.platform !== platform || found.arch !== arch) throw new Error(`rd_input.node is ${found.platform}-${found.arch}, wanted ${platform}-${arch}`);
  if (platform === process.platform && arch === process.arch) {
    const mod = load(file);
    for (const fn of REQUIRED) if (typeof mod[fn] !== 'function') throw new Error(`rd_input.node does not export ${fn}()`);
    return { ...found, loaded: true };
  }
  return { ...found, loaded: false };
}

module.exports = { detectBinary, verify };
if (require.main === module) {
  const [platform, arch, file] = process.argv.slice(2);
  const r = verify({ platform, arch, file: file || DEFAULT_FILE });
  console.log(`rd-input ok: ${r.platform}-${r.arch} (${r.loaded ? 'loaded' : 'header checked, cross-built'})`);
}
