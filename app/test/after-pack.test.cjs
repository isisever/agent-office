// The package check (scripts/after-pack.cjs): a package that lacks a file the window loads must fail the build.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { missingFromPackage, refsOf } = require('../scripts/after-pack.cjs');

const APP = path.join(__dirname, '..');
const text = {
  '/renderer/index.html': '<link rel="stylesheet" href="../node_modules/@xterm/xterm/css/xterm.css" /><script type="module" src="./app.js"></script>',
  '/renderer/app.js': "import { mountTerminal } from './terminal.js';\nif (!window.agentOffice) await import('./dev-mock.js');\n",
  '/renderer/terminal.js': "import { Terminal } from '../node_modules/@xterm/xterm/lib/xterm.mjs';\nexport { x } from './platform.js';\n",
  '/renderer/dev-mock.js': '',
  '/renderer/platform.js': '',
};
const complete = [...Object.keys(text), '/node_modules/@xterm/xterm/package.json', '/node_modules/@xterm/xterm/css/xterm.css', '/node_modules/@xterm/xterm/lib/xterm.mjs'];
const read = (f) => text[f] ?? '';

test('a complete package has nothing missing', () => {
  assert.deepStrictEqual(missingFromPackage({ files: complete, read, dependencies: ['@xterm/xterm'] }), []);
});

test('the 1.2.27 package (no node_modules/@xterm) is rejected', () => {
  const files = complete.filter((f) => !f.startsWith('/node_modules/@xterm/'));
  const missing = missingFromPackage({ files, read, dependencies: ['@xterm/xterm'] });
  assert.ok(missing.some((m) => m.startsWith('dependency @xterm/xterm')));
  assert.ok(missing.some((m) => m.startsWith('node_modules/@xterm/xterm/lib/xterm.mjs (referenced by renderer/terminal.js)')));
  assert.ok(missing.some((m) => m.startsWith('node_modules/@xterm/xterm/css/xterm.css (referenced by renderer/index.html)')));
});

test('a missing renderer module is rejected', () => {
  const missing = missingFromPackage({ files: complete.filter((f) => f !== '/renderer/platform.js'), read, dependencies: [] });
  assert.deepStrictEqual(missing, ['renderer/platform.js (referenced by renderer/terminal.js)']);
});

test('the real renderer: every reference resolves in the source tree and the node_modules imports are seen', () => {
  const dir = path.join(APP, 'renderer');
  let nodeModuleRefs = 0;
  for (const name of fs.readdirSync(dir).filter((f) => /\.(html|js|mjs)$/.test(f))) {
    for (const ref of refsOf(name, fs.readFileSync(path.join(dir, name), 'utf8'))) {
      if (ref.startsWith('../node_modules/')) { nodeModuleRefs++; continue; }   // not installed in CI (npm install --ignore-scripts still installs them, but keep the test independent)
      assert.ok(fs.existsSync(path.join(dir, ref)), `${name} refers to ${ref}`);
    }
  }
  assert.ok(nodeModuleRefs >= 3, 'the xterm stylesheet and both xterm modules are found');
});

test('the hook is wired into the build', () => {
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).build.afterPack, './scripts/after-pack.cjs');
});

test('the sherpa native check runs on darwin only (linux and win builds strip those packages)', async () => {
  const afterPack = require('../scripts/after-pack.cjs');
  for (const [platform, expectFail] of [['darwin', true], ['linux', false], ['win32', false]]) {
    const out = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ao-ap-'));
    const resources = platform === 'darwin' ? path.join(out, 'Agent Office.app', 'Contents', 'Resources') : path.join(out, 'resources');
    fs.mkdirSync(resources, { recursive: true }); fs.writeFileSync(path.join(resources, 'app.asar'), '');
    const appDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ao-app-')); fs.writeFileSync(path.join(appDir, 'package.json'), '{"dependencies":{}}');
    const asar = { listPackage: () => [], extractFile: () => Buffer.alloc(0) };
    const run = afterPack({ appOutDir: out, electronPlatformName: platform, arch: 3, packager: { appInfo: { productFilename: 'Agent Office' } } }, { appDir, asar });
    if (expectFail) await assert.rejects(run, /native module/); else await run;
  }
});
