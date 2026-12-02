// Studio's composer (contract v3.121): attachment chips and the model / permission pickers. Pure logic only; the DOM is
// renderer/chat.js. Main checks the same picker values (src/gui-session.js) before it writes a control request.

/** The models a GUI chat can switch to mid-session ('' = the one the session started with). */
export const MODEL_OPTIONS = ['', 'opus', 'sonnet', 'haiku'];
/** Claude Code's permission modes a GUI chat's picker lists, most autonomy first. bypassPermissions (Full access) cannot be
 * switched into mid-session: picking it turns the project's Skip permissions on and restarts the idle chat (main chat:setting). */
// the fallback when the account reported no list (main's gui.modes: model-list.js pickerModes)
export const MODE_OPTIONS = ['bypassPermissions', 'auto', 'acceptEdits', 'default', 'plan'];

/** v3.120 the permission modes a chat's picker offers: the account's reported list (gui.modes), else MODE_OPTIONS. */
export function modeChoices(gui) {
  const list = Array.isArray(gui?.modes) ? gui.modes.filter((m) => typeof m === 'string' && m) : [];
  return list.length ? list : MODE_OPTIONS;
}

/** A byte count as people read it: "812 B", "4.2 KB", "13 MB" (1024-based, one decimal under 10). '' when unknown. */
export function formatSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} ${units[i]}`;
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'tif', 'tiff']);
const CODE_EXT = new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs',
  'php', 'sh', 'zsh', 'json', 'yml', 'yaml', 'toml', 'xml', 'html', 'css', 'scss', 'sql', 'lua']);
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'rtf']);
const DOC_EXT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'pages', 'numbers']);
const ARCHIVE_EXT = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar']);

/** A file's base name (either separator). */
export function baseName(path) {
  const s = String(path || '').replace(/[\\/]+$/, '');
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1) || s;
}

/** What a chip shows for a file: 'image' | 'code' | 'text' | 'document' | 'archive' | 'file' (by MIME type, else extension). */
export function fileKind(name, type = '') {
  const tp = String(type || '').toLowerCase();
  if (tp.startsWith('image/')) return 'image';
  if (tp === 'application/pdf') return 'document';
  const base = baseName(name).toLowerCase();
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1) : '';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (CODE_EXT.has(ext)) return 'code';
  if (TEXT_EXT.has(ext) || tp.startsWith('text/')) return 'text';
  if (DOC_EXT.has(ext)) return 'document';
  if (ARCHIVE_EXT.has(ext)) return 'archive';
  return 'file';
}

/**
 * A chip's texts: { name, kind, meta } — meta is the size when known, else the extension in capitals, else ''.
 * @param {{ path?: string, size?: number, type?: string, dir?: boolean }} [f]
 */
export function chipInfo({ path = '', size, type = '', dir = false } = {}) {
  const name = baseName(path);
  if (dir) return { name, kind: 'folder', meta: '' };
  const sz = formatSize(size);
  const dot = name.lastIndexOf('.');
  return { name, kind: fileKind(name, type), meta: sz || (dot > 0 ? name.slice(dot + 1).toUpperCase() : '') };
}

/**
 * v3.121 the composer's chips after adding `incoming`: the chips already there keep their place, the new ones follow
 * in the order given (drop, paste or picker order); a path already there (or twice in `incoming`) is added once, and
 * an entry without a path is skipped. Returns a new list; folders stay one chip (never expanded).
 * @template {{ path: string }} F @param {F[]} list @param {F[]} incoming @returns {F[]}
 */
export function addChips(list, incoming) {
  const out = (list || []).slice();
  const seen = new Set(out.map((f) => f.path));
  for (const f of incoming || []) {
    if (!f || typeof f.path !== 'string' || !f.path || seen.has(f.path)) continue;
    seen.add(f.path);
    out.push(f);
  }
  return out;
}

/** v3.121 the hint while files are dragged over the chat: "Drop 3 files" (one: "Drop 1 file"; count unknown: "Drop files here"). */
export function dropText(count, t) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (!n) return t('chat.drop.any');
  return n === 1 ? t('chat.drop.one') : t('chat.drop.many', { count: n });
}

/** One path as Claude Code reads a mention: @path, quoted when it has a space (the chat's own insertPaths format). */
export const mention = (p) => (/\s/.test(p) ? `@"${String(p).replace(/"/g, '')}"` : `@${p}`);

/** The text sent for a message with file chips: the typed text, then the files as @mentions on their own line. */
export function withMentions(text, paths) {
  const list = (paths || []).filter((p) => typeof p === 'string' && p);
  if (!list.length) return text;
  const body = String(text || '').replace(/\s+$/, '');
  return `${body}${body ? '\n\n' : ''}${list.map(mention).join(' ')}`;
}

/**
 * A sent message's text split for display: the trailing line of @mentions (as withMentions writes it) becomes file
 * chips. → { text, files }. A message with no such last line is left as it is.
 */
export function splitMentions(text) {
  const s = String(text ?? '');
  const lines = s.split('\n');
  const last = lines[lines.length - 1].trim();
  const re = /@"([^"]+)"|@(\S+)/g;
  if (!last || !/^(?:@"[^"]+"|@\S+)(?:\s+(?:@"[^"]+"|@\S+))*$/.test(last)) return { text: s, files: [] };
  const files = [...last.matchAll(re)].map((m) => m[1] || m[2]).filter((p) => /[\\/]/.test(p));
  if (!files.length) return { text: s, files: [] };
  return { text: lines.slice(0, -1).join('\n').replace(/\s+$/, ''), files };
}

/**
 * v3.120 Studio UX: the model picker's options for a tab: the models its session reported (gui.models, from claude's
 * initialize answer; main falls back to the short aliases) → [{ value, label, description }]; label '' means the
 * app names it (chat.pick.model.*). A terminal tab or an older main: MODEL_OPTIONS.
 * @param {any} gui @returns {{ value: string, label: string, description: string }[]}
 */
export function modelChoices(gui) {
  const list = Array.isArray(gui?.models) ? gui.models.filter((/** @type {any} */ m) => m && typeof m.value === 'string') : [];
  if (list.length) return list.map((/** @type {any} */ m) => ({ value: m.value, label: typeof m.label === 'string' ? m.label : '', description: typeof m.description === 'string' ? m.description : '' }));
  return MODEL_OPTIONS.map((value) => ({ value, label: '', description: '' }));
}

/**
 * v3.120 the session runs in claude's auto mode but the project's Auto-approve was turned off in the Office afterwards:
 * the manager no longer answers what auto mode still asks. Shown as a note ("Auto mode, manager off"); the session's
 * mode is never changed for it. gui: the chat's GUI info, settings: what this chat last set (or started with).
 */
export function managerOffNote(gui, settings = {}) {
  if (!gui || gui.ended || gui.autoApprove !== false) return false;
  if (['bypass', 'desk'].includes(gui.modeLock)) return false;
  return settings?.mode === 'auto' && modeChoices(gui).includes('auto');
}

/**
 * May the permission mode be changed now? Free chats: always (also mid-turn). A skip-permissions chat ('bypass'): only
 * between turns, because leaving bypass turns the project's Skip permissions off and restarts the chat (it resumes
 * its session). A desk ('desk': its own permission rules) never.
 * @param {string} lock '' | 'bypass' | 'desk'
 * @param {boolean} busy a turn runs or a request waits
 */
export function modeChangeable(lock, busy) {
  if (lock === 'desk') return false;
  if (lock === 'bypass') return !busy;
  return true;
}

/**
 * The pickers' state for a tab. gui: the chat's GUI info (null: a terminal tab), settings: what this chat last set.
 * → { enabled, model, mode, why, lock, modeEnabled, managerNote } — why: '' | 'terminal' (a terminal tab: /model there) | 'busy' (a
 * turn runs: wait). lock (gui.modeLock): 'bypass' (started with skip permissions: the mode shows bypassPermissions; between
 * turns another pick turns Skip permissions off, see modeChangeable) | 'desk' (a desk's own permission rules: the mode cannot change) | ''. The model picker is never locked.
 */
export function pickerState(gui, settings = {}) {
  const model = modelChoices(gui).some((m) => m.value === settings?.model) ? settings.model : '';
  const lock = gui && ['bypass', 'desk'].includes(gui.modeLock) ? gui.modeLock : '';
  const set = modeChoices(gui).includes(settings?.mode) ? settings.mode : 'default';
  // v1.1.4 the mode claude reports at init is the one in force: it wins over what the app last set. A bypass-locked chat
  // whose session reports another mode is not really in Full access: `mismatch` carries that mode for a warning pill.
  const reported = typeof settings?.reportedMode === 'string' ? settings.reportedMode : '';
  const mismatch = lock === 'bypass' && reported && reported !== 'bypassPermissions' ? reported : '';
  const mode = lock === 'bypass' ? 'bypassPermissions' : (modeChoices(gui).includes(reported) ? reported : set);
  // v3.120 the project's Auto-approve is on but this session runs another mode: the manager still answers its prompts
  const managerNote = Boolean(gui) && gui.autoApprove === true && !lock && mode !== 'auto';
  if (!gui || gui.ended) return { enabled: false, model, mode, why: 'terminal', lock, modeEnabled: false, managerNote: false };
  // v3.147 the permission mode stays changeable mid-turn (claude's set_permission_mode applies to its next tool request)
  const busy = Boolean(gui.live?.busy) || (gui.asks || []).length > 0;
  const modeEnabled = modeChangeable(lock, busy);
  if (busy) return { enabled: false, model, mode, why: 'busy', lock, modeEnabled, managerNote, ...(mismatch ? { mismatch } : {}) };
  return { enabled: true, model, mode, why: '', lock, modeEnabled, managerNote, ...(mismatch ? { mismatch } : {}) };
}

/**
 * A native <select>'s options as one string: their values, labels, titles and flags. Two lists with the same key draw
 * the same picker, so it is not rebuilt.
 * @param {{ value: string, label: string, title?: string, disabled?: boolean, hidden?: boolean }[]} options
 */
export function optionsKey(options) {
  return (Array.isArray(options) ? options : [])
    .map((o) => [o.value, o.label, o.title || '', o.disabled ? 1 : 0, o.hidden ? 1 : 0].join('\u0001')).join('\u0002');
}

/**
 * Whether a redraw may touch a native <select>. Replacing or re-labelling its options, or setting its value, closes
 * an open dropdown (Chromium on macOS re-shows the native menu on any change), so nothing is touched while the picker
 * is focused (open, or just used) unless force says the person's own choice just ended. The options are rebuilt only
 * when their key changed; the value is set only when it differs (or after a rebuild).
 * @param {{ shownKey: string | null | undefined, key: string, focused: boolean, value: string, want: string, force?: boolean }} s
 * @returns {{ rebuild: boolean, setValue: boolean }}
 */
export function selectPlan({ shownKey, key, focused, value, want, force = false }) {
  if (focused && !force) return { rebuild: false, setValue: false };
  const rebuild = shownKey !== key;
  return { rebuild, setValue: rebuild || value !== want };
}

/**
 * Does this Enter keydown submit the composer? Not Shift+Enter, and not one that belongs to an input method:
 * isComposing, keyCode 229, or a keydown right after compositionend (some IMEs fire compositionend first, so the
 * commit Enter arrives with isComposing false).
 * @param {{ key: string, shiftKey?: boolean, isComposing?: boolean, keyCode?: number }} e
 * @param {number} [sinceCompositionEnd] ms since the last compositionend (Infinity when none)
 */
export function enterSubmits(e, sinceCompositionEnd = Infinity) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return false;
  return !(sinceCompositionEnd < 100);
}
