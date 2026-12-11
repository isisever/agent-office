'use strict';
// Meetings phone link (WP5a): wires the disk-backed upload store and the read-only views into the Link as its `meetings` dep.
// Frames: meet-list, meet-get, meet-up-begin/data/end/done and the meet-changed push (see CONTRACT v3.216).
const fs = require('fs');
const path = require('path');
const { createUploads } = require('./uploads.js');

const SWEEP_MS = 60 * 60 * 1000;

/**
 * @param {{ store: any, linkHost?: any, link?: any, onChanged?: (cb: (row: object) => void) => (() => void), toRow?: (meta: any) => object, setTimer?: Function, now?: () => number }} deps
 *   store: WP1 store ({ list, get, update, remove, create, dirOf }); linkHost: LH.setupLink() result (`linkHost.link()` is the Link);
 *   onChanged: subscribe to list changes (WP3 pipeline/store events); toRow: meta -> meetings:list row (default: identity of the allow-listed fields)
 * @returns {{ dep: object, attach: (link?: any) => boolean, uploadsOpen: (mid: string) => boolean, dispose: () => void }}
 */
function register(/** @type {any} */ deps = {}) {
  const { store } = deps;
  if (!store) return { dep: null, attach: () => false, uploadsOpen: () => false, dispose() {} };
  const uploads = createUploads({ store, now: deps.now, onDone: (mid) => { try { deps.pipeline?.enqueue(mid); } catch { /* stays queued: requeueOnStart picks it up */ } } });
  const rowOf = deps.toRow || ((meta) => meta);
  const readJson = (mid, name) => {
    try { return JSON.parse(fs.readFileSync(path.join(store.dirOf(mid), name), 'utf8')); } catch { return null; }
  };
  const dep = {
    list: () => store.list().slice(0, 100).map(rowOf),
    readPart: (mid, part) => readJson(mid, part === 'transcript' ? 'transcript.json' : 'analysis.json'),
    uploads,
    onChanged: (cb) => (deps.onChanged ? deps.onChanged((row) => cb(rowOf(row))) : () => {}),
  };
  const attach = (link) => {
    const l = link || (typeof deps.linkHost?.link === 'function' ? deps.linkHost.link() : deps.link);
    if (!l || typeof l.setMeetings !== 'function') return false;
    l.setMeetings(dep);
    return true;
  };
  attach();
  const timer = (deps.setTimer || setInterval)(() => { try { uploads.sweepIdle(); } catch { /* retry next hour */ } }, SWEEP_MS);
  timer?.unref?.();
  return { dep, attach, uploadsOpen: (mid) => uploads.hasOpen(mid), dispose() { clearInterval(timer); } };
}

module.exports = { register };
