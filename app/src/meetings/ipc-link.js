'use strict';
// Meetings phone link (WP5a): wires the disk-backed upload store and the read-only views into the Link as its `meetings` dep.
// Frames: meet-list, meet-get, meet-up-begin/data/end/done and the meet-changed push (see CONTRACT v3.216).
const fs = require('fs');
const path = require('path');
const { createUploads } = require('./uploads.js');
const AC = require('./analysis-core.js');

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
    readPart: (mid, part) => {
      if (part !== 'transcript') {
        // a stale summary may still quote removed speech: withhold it until Re-analyze
        let meta = null;
        try { meta = store.get(mid); } catch { /* removed meanwhile */ }
        return meta?.analysisStale ? null : readJson(mid, 'analysis.json');
      }
      const tr = readJson(mid, 'transcript.json');
      if (!tr || !Array.isArray(tr.segments)) return tr;
      let meta = null;
      try { meta = store.get(mid); } catch { /* removed meanwhile */ }
      // left-out segments and excluded speakers never reach the phone; spk carries the effective speaker
      const segments = tr.segments.filter((s) => !AC.isExcluded(s, meta?.excludedSpeakers)).map((s) => {
        const { spkManual, ...rest } = s || {};
        return Number.isInteger(AC.effSpk(s)) ? { ...rest, spk: AC.effSpk(s) } : rest;
      });
      return { ...tr, segments };
    },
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
