// Exit trail: one line per event that can end the app or its processes, appended to a small log file so an
// unexplained exit ("the Dock dot disappeared") leaves evidence. Pure helpers plus a tiny file writer; no Electron.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 256 * 1024;   // rotated to <file>.1 above this

/** @param {string} dir directory for exit.log (created on demand)
 *  @param {() => Date} [now] */
function createExitLog(dir, now = () => new Date()) {
  const file = path.join(dir, 'exit.log');
  /** @param {string} event @param {Record<string, unknown>} [info] scalar values only; never pass secrets */
  function log(event, info = {}) {
    try {
      const parts = Object.entries(info).map(([k, v]) => `${k}=${String(v).replace(/\s+/g, ' ').slice(0, 200)}`);
      const line = `${now().toISOString()} ${event}${parts.length ? ' ' + parts.join(' ') : ''}\n`;
      fs.mkdirSync(dir, { recursive: true });
      try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, file + '.1'); } catch { /* no file yet */ }
      fs.appendFileSync(file, line);
    } catch { /* logging must never throw */ }
  }
  return { file, log };
}

module.exports = { createExitLog, MAX_BYTES };
