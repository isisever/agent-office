'use strict';
// Loads the compiled addon; returns null when it is not built for this platform.
const path = require('path');
function load() {
  const rel = path.join('build', 'Release', 'rd_input.node');
  for (const base of [__dirname, __dirname.replace('app.asar', 'app.asar.unpacked')]) {
    try { return require(path.join(base, rel)); } catch { /* try next */ }
  }
  return null;
}
module.exports = load();
