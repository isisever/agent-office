'use strict';
// Meetings IPC (WP3). Requires and calls the capture (WP1), STT (WP2) and link (WP5) registrars and owns the
// renderer-facing `meetings:*` handlers. Filled in by the following commits.
const capture = require('./ipc-capture.js');
const stt = require('./ipc-stt.js');
const link = require('./ipc-link.js');

function register(deps) {
  capture.register(deps);
  stt.register(deps);
  link.register(deps);
}

module.exports = { register };
