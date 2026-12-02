// Import overrides for bare-pack. app/src/link-wire.js (shared with the phone) pulls in team-chat.js, which
// requires desktop-only node modules; the phone never calls those code paths, so they resolve to shims.
const { pathToFileURL } = require('url');
const path = require('path');
const u = (f) => pathToFileURL(path.join(__dirname, f)).href;
module.exports = { crypto: u('crypto-shim.js'), 'node:crypto': u('crypto-shim.js'), fs: u('empty-shim.js'), 'node:fs': u('empty-shim.js'), path: u('empty-shim.js'), 'node:path': u('empty-shim.js') };
