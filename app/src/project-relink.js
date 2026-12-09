// Change a project's folder (pure helpers, no Electron; tested with node --test).
// Everything the app keys by project id (sessions, journals, HQ, backup entries) is untouched: only `dir` changes.
// What is keyed by the folder path is Claude Code's history folder (~/.claude/projects/<slug>/), which is copied, never moved.
const fs = require('fs');
const path = require('path');
const { memorySlug } = require('./memory.js');

const sameDir = (a, b) => path.resolve(String(a)).normalize('NFC').toLowerCase() === path.resolve(String(b)).normalize('NFC').toLowerCase();

/**
 * Checks a folder picked for a project. Returns { ok: true, dir } or { ok: false, error } where error is
 * 'missing' | 'notDir' | 'sameDir' | 'used' | 'invalid'. `isDir`/`realpath` are injectable for tests.
 */
function validateNewDir(state, id, dir, { isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } }, exists = fs.existsSync, realpath = (d) => { try { return fs.realpathSync(d); } catch { return d; } } } = {}) {
  const p = (state?.projects || []).find((x) => x.id === id);
  if (!p || typeof dir !== 'string' || !dir.trim()) return { ok: false, error: 'invalid' };
  if (!exists(dir)) return { ok: false, error: 'missing' };
  if (!isDir(dir)) return { ok: false, error: 'notDir' };
  const real = realpath(dir);
  if (sameDir(p.dir, dir) || sameDir(p.dir, real)) return { ok: false, error: 'sameDir' };
  if (state.projects.some((x) => x.id !== id && (sameDir(x.dir, dir) || sameDir(x.dir, real)))) return { ok: false, error: 'used' };
  return { ok: true, dir };
}

/** The same state with the project's dir replaced (name, id, account and every other setting stay); unknown id returns the same state. */
function relinkProject(state, id, dir) {
  if (!state.projects.some((p) => p.id === id)) return state;
  return { ...state, projects: state.projects.map((p) => (p.id === id ? { ...p, dir } : p)) };
}

/** Claude Code history folders to copy: [{ from, to }] for each config root; empty when a slug is unusable or equal; an existing `to` is merged into without overwriting. */
function historyCopies(roots, oldDir, newDir, exists = fs.existsSync) {
  const a = memorySlug(oldDir), b = memorySlug(newDir);
  if (!a || !b || a === b) return [];
  const out = [];
  for (const root of roots) {
    const from = path.join(root, 'projects', a), to = path.join(root, 'projects', b);
    if (exists(from)) out.push({ from, to });
  }
  return out;
}

/** True when a terminal of the project (main tab `id` or an extra tab `id:n`) is running. @param {Iterable<string>} termIds */
function hasRunningTerminal(termIds, id) {
  for (const k of termIds) if (k === id || String(k).startsWith(`${id}:`)) return true;
  return false;
}

/** Runs the copies (recursive, never overwriting, never deleting). Returns the number of folders copied. */
function copyHistory(copies) {
  let n = 0;
  for (const { from, to } of copies) {
    try { fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: false }); n++; } catch { /* history is a convenience; the relink itself must not fail */ }
  }
  return n;
}

module.exports = { hasRunningTerminal, validateNewDir, relinkProject, historyCopies, copyHistory };
