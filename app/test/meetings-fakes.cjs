'use strict';
// In-memory store fake for the Meetings WP3 tests (the real store is WP1's).
const fs = require('fs');
const os = require('os');
const path = require('path');

function fakeStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-meet-t-'));
  const metas = new Map();
  const ID = /^(m-\d{8}-\d{6}-[0-9a-f]{4}|p-[0-9a-f-]{36})$/;
  const store = {
    root,
    dirOf(id) { if (typeof id !== 'string' || !ID.test(id)) throw new Error('bad id'); return path.join(root, id); },
    add(meta) { fs.mkdirSync(store.dirOf(meta.id), { recursive: true }); metas.set(meta.id, { v: 1, title: 't', createdAt: 1, source: 'mac', channels: ['mic'], speakers: { me: 'Me', others: 'Others', phone: 'Speaker' }, lang: 'auto', prompt: '', ...meta }); return metas.get(meta.id); },
    get(id) { try { store.dirOf(id); } catch { return null; } return metas.get(id) || null; },
    list() { return [...metas.values()]; },
    update(id, p) { const m = { ...metas.get(id), ...p }; for (const k of Object.keys(m)) if (m[k] === undefined) delete m[k]; metas.set(id, m); return m; },
    remove(id) { metas.delete(id); fs.rmSync(store.dirOf(id), { recursive: true, force: true }); },
  };
  return store;
}
module.exports = { fakeStore };
