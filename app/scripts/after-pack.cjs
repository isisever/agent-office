// electron-builder afterPack hook (package.json build.afterPack; the Linux and Windows configs inherit it): the packed
// app.asar must hold everything the window loads. 1.2.27 shipped without node_modules/@xterm, so the renderer's module
// graph never linked and every updated user got an empty window. Strict: a missing file fails the build, so such a
// package is never signed or published.
const fs = require('node:fs');
const path = require('node:path');

/** the files a renderer file refers to by a relative path: script src, link href and static/dynamic imports */
function refsOf(file, text) {
  const refs = [];
  if (file.endsWith('.html')) {
    for (const m of text.matchAll(/\b(?:src|href)="(\.{1,2}\/[^"#?]+)"/g)) refs.push(m[1]);
  } else {
    for (const m of text.matchAll(/(?:^|[\s;])(?:import|export)\b[^'"`;]*?from\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) refs.push(m[1]);
    for (const m of text.matchAll(/(?:^|[\s;])import\s*['"](\.{1,2}\/[^'"]+)['"]/gm)) refs.push(m[1]);
    for (const m of text.matchAll(/\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) refs.push(m[1]);
  }
  return refs;
}

/**
 * What the package lacks.
 * @param {{ files: string[], read: (file: string) => string, dependencies: string[] }} input files: posix paths inside
 *   the asar with a leading slash; read: the text of one of them
 * @returns {string[]} one line per missing file, empty when the package is complete
 */
function missingFromPackage({ files, read, dependencies }) {
  const have = new Set(files);
  const missing = [];
  for (const dep of dependencies) {
    if (!have.has(`/node_modules/${dep}/package.json`)) missing.push(`dependency ${dep} (node_modules/${dep}/package.json)`);
  }
  for (const file of files) {
    if (!/^\/renderer\/[^/]+\.(html|js|mjs)$/.test(file)) continue;
    for (const ref of refsOf(file, read(file))) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), ref));
      if (!have.has(target)) missing.push(`${target.slice(1)} (referenced by ${file.slice(1)})`);
    }
  }
  return [...new Set(missing)];
}

/** @param {{ appOutDir: string, electronPlatformName: string, packager: any }} context */
module.exports = async function afterPack(context, { appDir = path.join(__dirname, '..'), asar = require('@electron/asar') } = {}) {
  const resources = context.electronPlatformName === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const archive = path.join(resources, 'app.asar');
  if (!fs.existsSync(archive)) throw new Error(`package check: ${archive} not found`);
  const files = asar.listPackage(archive, { isPack: false }).map((f) => f.split(path.sep).join('/'));
  const read = (file) => asar.extractFile(archive, file.slice(1)).toString('utf8');
  const dependencies = Object.keys(JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).dependencies || {});
  const missing = missingFromPackage({ files, read, dependencies });
  if (missing.length) throw new Error(`package check: app.asar is incomplete, the app would open an empty window. Missing:\n  ${missing.join('\n  ')}`);
  console.log(`package check: app.asar complete (${files.length} entries, ${dependencies.length} dependencies)`);
};
module.exports.missingFromPackage = missingFromPackage;
module.exports.refsOf = refsOf;
