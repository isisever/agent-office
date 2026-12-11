// Meetings model IPC (spec 2.6): meetings:model:status | download | remove. WP3's ipc.js calls register(deps) with
// deps = { ipcMain, fromWin, stt, emit? } where `stt` is createStt(...) from ./stt.js.
'use strict';

function register({ ipcMain, fromWin = (/** @type {any} */ _e) => true, stt, emit = (/** @type {any} */ _p) => {} }) {
  const guard = (e) => { try { return Boolean(fromWin(e)); } catch { return false; } };
  ipcMain.handle('meetings:model:status', (e) => (guard(e) ? stt.modelStatus() : { models: {}, vad: { present: false } }));
  ipcMain.handle('meetings:model:download', async (e, id) => {
    if (!guard(e) || typeof id !== 'string') return { ok: false, error: 'denied' };
    try {
      await stt.download(id, (p) => emit({ phase: 'download', model: id, ...p }));
      return { ok: true };
    } catch (err) { return { ok: false, error: String(err?.message || err) === 'checksum' ? 'checksum' : 'failed' }; }
  });
  ipcMain.handle('meetings:model:remove', (e, id) => (guard(e) && typeof id === 'string' ? stt.remove(id) : { ok: false, reason: 'denied' }));
}

module.exports = { register };
