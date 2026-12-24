// Meetings (desktop UI, macOS only in Phase 1): the list page with the record bar, the detail page (Summary / Transcript /
// Ask) and the title-bar REC pill. It talks only to window.agentOffice.meetings (the frozen shape of the Meetings spec 2.6).
// Every text from a meeting (title, transcript, summary) is put in with textContent: meeting text is data, never markup.

import { icon } from './studio-icons.js';

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return e;
}

/**
 * Owner tokens of an analysis: the English defaults ("Me", "Others", "Speaker", "Speaker N") and the localized Turkish
 * defaults ("Ben", "Diğerleri", "Konuşmacı", "Konuşmacı N") map to the current speaker names, so renaming after the
 * analysis also updates the owners. Any other owner text (a real person's name) is shown as written.
 * @param {string} owner @param {{ me: string, others: string, phone: string, spk: (n: number) => string }} names
 */
export function ownerLabel(owner, names) {
  const text = String(owner ?? '').trim();
  const m = /^(me|ben|others|diğerleri|speaker|konuşmacı)(?:\s+(\d+))?$/iu.exec(text);
  if (!m) return text;
  const word = m[1].toLowerCase();
  if (m[2]) return /^(speaker|konuşmacı)$/u.test(word) ? names.spk(Number(m[2])) : text;
  if (word === 'me' || word === 'ben') return names.me;
  if (word === 'others' || word === 'diğerleri') return names.others;
  return names.phone;
}

const pad2 = (n) => String(n).padStart(2, '0');
/** 12:31 for seconds under an hour, 1:02:03 above. */
export function clock(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}
/** Timer text for a running recording: always hh:mm:ss. */
export const timer = (ms) => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`; };
/** dBFS (-60..0) as a 0..1 meter fill. */
export const meterFill = (db) => (Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0);
const defaultTitle = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const GB = (n) => `${(n / 1e9).toFixed(1)} GB`;
const ACTIVE = new Set(['recording', 'paused', 'uploading', 'queued', 'transcribing', 'diarizing', 'analyzing']);

/** Editable controls whose typed text a redraw must not lose (checkboxes and buttons are not text). */
const EDITABLE = 'input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select, [contenteditable]';
const editableKeys = (root) => {
  const seen = new Map();
  return [...root.querySelectorAll(EDITABLE)].map((n) => {
    const base = n.id || `${n.getAttribute?.('aria-label') || n.getAttribute?.('placeholder') || n.tagName}`;
    const i = seen.get(base) || 0; seen.set(base, i + 1);
    return { n, key: `${base}#${i}` };
  });
};
/**
 * What the meetings view must do for a recorder state change: 'render' (recording started/stopped, the screen switch or
 * the pause state changed: the bar's buttons and dot must be redrawn), 'timer' (only the clock moved) or 'none'.
 * @param {{ recording?: boolean, paused?: boolean, screen?: boolean } | null | undefined} prev
 * @param {{ recording?: boolean, paused?: boolean, screen?: boolean } | null | undefined} next
 * @returns {'render' | 'timer' | 'none'}
 */
export function recStateAction(prev, next) {
  const a = prev || {}; const b = next || {};
  if (!!a.recording !== !!b.recording) return 'render';
  if (!b.recording) return 'none';
  if (!!a.screen !== !!b.screen || !!a.paused !== !!b.paused) return 'render';
  return 'timer';
}
/**
 * Before a redraw: remember the typed value of every text control and which one has focus (with its selection), so the
 * redraw does not steal focus or drop half-typed text (Ask question, speaker rename, search, title).
 * @param {any} root @param {any} active document.activeElement
 */
export function snapshotEditables(root, active) {
  const items = editableKeys(root).map(({ n, key }) => ({ key, value: n.value, focus: n === active, start: n.selectionStart ?? null, end: n.selectionEnd ?? null }));
  return items.filter((x) => x.focus || (x.value !== '' && x.value != null));
}
/** After a redraw: put the values back (only when the control is still empty/default) and refocus the one that had focus. */
export function restoreEditables(root, snap) {
  const byKey = new Map(editableKeys(root).map(({ n, key }) => [key, n]));
  for (const x of snap || []) {
    const n = byKey.get(x.key); if (!n) continue;
    if (x.value !== n.value && !(n.value && !x.focus)) n.value = x.value;
    if (x.focus) { n.focus?.({ preventScroll: true }); if (x.start != null) { try { n.setSelectionRange?.(x.start, x.end ?? x.start); } catch { /* not a text control */ } } }
  }
}

/**
 * The Meetings view.
 * @param {{ api: any, t: (k: string, v?: any) => string, projects: () => Promise<{ id: string, name: string }[]>,
 *   openBoardCard?: (taskId: string) => void }} o
 */
export function mountMeetings({ api, t, projects, openBoardCard }) {
  const root = el('div', { class: 'mt-root' });
  let list = [];
  let sel = null;            // open meeting id
  let detail = null;         // { meta, transcript, analysis, qa }
  let tab = 'summary';
  let models = null;         // meetings.model.status()
  let settings = null;
  let rec = { recording: false };
  let level = { mic: -90, system: -90 };
  let startError = '';
  let showStart = false;
  let showSettings = false;
  let find = '';
  let ch = 'mic';            // channel the audio player uses
  let filt = 'all';          // transcript filter: 'all' | 'mic' | 'system'
  let pickFor = null;        // action item id whose project picker is open
  let pickList = [];
  let askBusy = false;
  let note = '';
  let menuOpen = false;
  let spkOpen = false;
  /** Speaker-count pick in the open panel: kept outside render() so a background re-render does not reset it to the stored value. */
  let spkCountPick = /** @type {number | null} */ (null);
  let showRemoved = false;
  let segPick = -1;   // index of the transcript segment whose speaker picker is open
  const timers = [];

  const tick = (fn) => { try { const r = fn(); if (r?.catch) r.catch(() => {}); } catch { /* ignore */ } };
  async function loadList() { list = (await api.list()) || []; }
  async function loadModels() { models = await api.model?.status?.().catch(() => null); }
  async function loadDetail() { detail = sel ? await api.get(sel).catch(() => null) : null; }
  async function refresh() {
    await Promise.all([loadList(), loadModels(), api.settings?.().then((s) => { settings = s || settings; }).catch(() => {})]);
    if (sel) await loadDetail();
    render();
  }

  const stateLabel = (m) => {
    const pct = Number.isFinite(m.progress) ? Math.round(m.progress * 100) : null;
    if (m.state === 'transcribing' && pct != null) return t('meetings.state.transcribingPct', { pct });
    return t(`meetings.state.${m.state}`);
  };
  const chip = (m) => el('span', { class: `mt-chip mt-${m.state}`, title: m.error ? t(`meetings.error.${m.error}`) : '' }, stateLabel(m));
  const modelId = () => settings?.model || Object.keys(models?.models || {})[0] || 'large-v3';
  const modelPresent = () => Boolean(models?.models?.[modelId()]?.present);

  // ---- record bar
  function levelBar(label, db, off) {
    return el('div', { class: `mt-meter${off ? ' off' : ''}` }, el('span', { class: 'mt-meter-label' }, label),
      el('span', { class: 'mt-meter-track' }, el('span', { class: 'mt-meter-fill', style: `width:${Math.round(meterFill(db) * 100)}%` })));
  }
  function recordBar() {
    if (rec.recording) {
      const sysWarn = rec.system === 'denied' || rec.system === 'silent' || rec.system === 'off';
      const warnText = rec.system === 'off' ? t('meetings.warnMicOnly') : rec.system === 'denied' ? t('meetings.warnDenied') : t('meetings.warnSilent');
      return el('div', { class: 'mt-recbar' },
        el('div', { class: 'mt-recbar-top' },
          el('span', { class: `mt-recdot${rec.paused ? ' paused' : ''}` }),
          el('span', { class: 'mt-timer', id: 'mt-timer' }, timer(rec.elapsedMs)),
          el('span', { class: 'mt-recname' }, list.find((m) => m.id === rec.id)?.title || ''),
          el('span', { class: 'mt-spacer' }),
          el('button', { class: 'mt-btn', type: 'button', onclick: () => tick(() => (rec.paused ? api.resume() : api.pause())) }, rec.paused ? t('meetings.resume') : t('meetings.pause')),
          el('button', { class: 'mt-btn mt-stop', type: 'button', onclick: () => tick(() => api.stop()) }, t('meetings.stop'))),
        rec.screen ? el('div', { class: 'mt-screen-on' }, el('span', {}, t('meetings.screenOn')), el('button', { class: 'mt-btn mt-quiet', type: 'button', onclick: () => tick(() => api.screenOff?.()) }, t('meetings.screenTurnOff'))) : null,
        el('div', { class: 'mt-meters' }, levelBar(t('meetings.me'), level.mic, false), levelBar(t('meetings.others'), level.system, rec.system === 'off')),
        sysWarn ? el('div', { class: 'mt-warn' }, warnText) : null);
    }
    const title = el('input', { class: 'mt-input', id: 'mt-title', placeholder: defaultTitle(), 'aria-label': t('meetings.titleLabel') });
    const prompt = el('input', { class: 'mt-input', id: 'mt-prompt', maxlength: '200', value: settings?.prompt || '', placeholder: t('meetings.promptHint'), 'aria-label': t('meetings.promptLabel') });
    const countStart = el('input', { class: 'mt-input', id: 'mt-start-count', type: 'number', min: '0', max: '12', placeholder: t('meetings.speakerAuto'), 'aria-label': t('meetings.speakerCount') });
    const begin = async () => {
      startError = '';
      const r = await api.start({ title: title.value.trim() || defaultTitle(), prompt: prompt.value.trim().slice(0, 200), speakerCount: Number(countStart.value) || 0 }).catch(() => ({ ok: false, error: 'no-capture' }));
      if (r?.ok) { showStart = false; sel = null; detail = null; } else startError = t(`meetings.startError.${r?.error || 'no-capture'}`);
      await refresh();
    };
    return el('div', { class: 'mt-recbar idle' },
      showStart
        ? el('div', { class: 'mt-start' },
          el('label', { class: 'mt-field' }, t('meetings.titleLabel'), title),
          el('label', { class: 'mt-field' }, t('meetings.promptLabel'), prompt),
          el('label', { class: 'mt-field' }, t('meetings.speakerCount'), countStart),
          el('div', { class: 'mt-row' }, el('button', { class: 'mt-btn mt-primary', type: 'button', onclick: begin }, icon('mic', 14), t('meetings.startRecording')),
            el('button', { class: 'mt-btn', type: 'button', onclick: () => { showStart = false; render(); } }, t('meetings.cancel'))))
        : el('div', { class: 'mt-row' },
          el('button', { class: 'mt-btn mt-primary mt-big', id: 'mt-record', type: 'button', onclick: () => { showStart = true; render(); } }, icon('mic', 16), t('meetings.record')),
          el('span', { class: 'mt-hint' }, t('meetings.recordHint'))),
      startError ? el('div', { class: 'mt-warn' }, startError) : null);
  }

  function modelBar() {
    const id = modelId();
    const m = models?.models?.[id];
    if (!m || m.present) return null;
    const pct = m.downloading && m.size ? Math.round(((m.got || 0) / m.size) * 100) : null;
    return el('div', { class: 'mt-model' },
      el('span', {}, m.downloading ? t('meetings.model.downloading', { pct: pct ?? 0 }) : t('meetings.model.missing', { size: GB(m.size || 3.1e9) })),
      m.downloading ? el('span', { class: 'mt-meter-track mt-grow' }, el('span', { class: 'mt-meter-fill', style: `width:${pct ?? 0}%` }))
        : el('button', { class: 'mt-btn', type: 'button', onclick: () => tick(async () => { await api.model.download(id); await refresh(); }) }, icon('down', 14), t('meetings.model.download')));
  }

  // ---- list
  function row(m) {
    const d = new Date(m.createdAt);
    return el('div', { class: 'mt-item', role: 'button', tabindex: '0', onclick: () => open(m.id), onkeydown: (e) => { if (e.key === 'Enter') open(m.id); } },
      el('span', { class: 'mt-src', title: t(`meetings.source.${m.source}`) }, icon(m.source === 'phone' ? 'phone' : 'laptop', 14)),
      el('span', { class: 'mt-item-main' }, el('span', { class: 'mt-item-title' }, m.title || defaultTitle()),
        el('span', { class: 'mt-item-sub' }, `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${pad2(d.getHours())}:${pad2(d.getMinutes())}${m.durationMs ? ` · ${clock(m.durationMs / 1000)}` : ''}`)),
      chip(m));
  }
  function renderList() {
    const warnModel = !modelPresent() && list.some((m) => m.state === 'queued');
    return [
      el('div', { class: 'mt-head' }, el('h2', { class: 'mt-h' }, t('meetings.title')),
        el('button', { class: 'mt-btn mt-quiet', type: 'button', 'aria-expanded': String(showSettings), onclick: () => { showSettings = !showSettings; render(); } }, icon('gear', 14), t('meetings.settings'))),
      showSettings ? settingsBox() : null,
      recordBar(), modelBar(),
      warnModel ? el('div', { class: 'mt-hint' }, t('meetings.waitingModel')) : null,
      list.length ? el('div', { class: 'mt-list' }, ...list.map(row)) : el('div', { class: 'mt-empty' }, t('meetings.empty')),
    ];
  }

  function settingsBox() {
    const s = settings || {};
    const save = (patch) => tick(async () => { settings = (await api.setSettings(patch)) || { ...s, ...patch }; render(); });
    const sel2 = (key, opts, labelFor) => el('select', { class: 'mt-input', onchange: (e) => save({ [key]: e.target.value }) },
      ...opts.map((o) => el('option', { value: o, selected: (s[key] || opts[0]) === o }, labelFor(o))));
    const ids = Object.keys(models?.models || {});
    return el('div', { class: 'mt-settings' },
      ids.length > 1 ? el('label', { class: 'mt-field' }, t('meetings.set.model'), sel2('model', ids, (x) => x)) : null,
      models?.models?.[modelId()]?.present ? el('button', { class: 'mt-btn', type: 'button', onclick: () => { if (confirm(t('meetings.set.deleteModelConfirm'))) tick(async () => { await api.model.remove(modelId()); await refresh(); }); } }, t('meetings.set.deleteModel')) : null,
      el('label', { class: 'mt-field' }, t('meetings.set.lang'), sel2('lang', ['auto', 'tr', 'en'], (x) => t(`meetings.lang.${x}`))),
      el('label', { class: 'mt-field' }, t('meetings.set.prompt'), el('input', { class: 'mt-input', maxlength: '200', value: s.prompt || '', onchange: (e) => save({ prompt: e.target.value.slice(0, 200) }) })),
      el('label', { class: 'mt-field' }, t('meetings.set.analysis'), sel2('analysisModel', ['sonnet', 'opus'], (x) => x)),
      /Mac/.test(navigator.platform) ? el('label', { class: 'mt-field' }, el('input', { type: 'checkbox', checked: s.screenText !== false, onchange: (e) => save({ screenText: e.target.checked }) }), ' ', t('meetings.set.screen')) : null,
      /Mac/.test(navigator.platform) && s.screenText !== false ? el('label', { class: 'mt-field' }, t('meetings.set.screenEvery'),
        el('select', { class: 'mt-input', onchange: (e) => save({ screenIntervalSec: Number(e.target.value) }) }, ...[10, 20, 30, 60, 120].map((n) => el('option', { value: String(n), selected: (s.screenIntervalSec || 20) === n }, `${n} s`)))) : null);
  }

  // ---- detail
  async function open(id) { showRemoved = false; sel = id; tab = 'summary'; find = ''; ch = 'mic'; filt = 'all'; note = ''; menuOpen = false; pickFor = null; await loadDetail(); render(); }
  function back() { sel = null; detail = null; render(); }
  /** The speaker a segment counts under: the user's per-segment choice (spkManual) wins over the diarized spk. */
  const effSpk = (x) => (x.spkManual > 0 ? x.spkManual : x.spk);
  const excludedIds = () => (Array.isArray(detail?.meta?.excludedSpeakers) ? detail.meta.excludedSpeakers : []);
  const isHidden = (x) => x.spkManual === -1 || (x.ch === 'system' && excludedIds().includes(effSpk(x)));
  const spkIds = () => [...new Set((detail?.transcript?.segments || []).filter((x) => x.ch === 'system' && effSpk(x) > 0 && x.spkManual !== -1).map(effSpk))].sort((a, b) => a - b);
  /** Current names for the canonical owner tokens: the user's names when set, else the localized defaults. */
  const ownerNames = () => ({ me: speakerName('mic'), others: speakerName('system'), phone: speakerName('phone'), spk: (n) => speakerName('system', n) });
  const speakerName = (c, spk) => { const sp = { ...(detail?.meta?.speakers || {}) }; if (sp.me === 'Me') delete sp.me; if (sp.others === 'Others') delete sp.others; if (sp.phone === 'Speaker') delete sp.phone /* legacy meetings stored the English defaults; new ones store {} */; if (c === 'system' && spk > 0) return detail?.meta?.speakerNames?.[spk] || t('meetings.speakerN', { n: spk }); return c === 'mic' ? sp.me || t('meetings.me') : c === 'system' ? sp.others || t('meetings.others') : sp.phone || t('meetings.speaker'); };

  let audio = null;
  async function playAt(sec, channel) {
    const meta = detail?.meta; if (!meta) return;
    const want = channel || (meta.channels || []).includes(ch) ? ch : (meta.channels || [])[0];
    if (want) ch = want;
    const url = await api.audioUrl(meta.id, ch);
    if (!audio) audio = new window.Audio();
    if (audio.dataset.src !== url) { audio.src = url; audio.dataset.src = url; }
    const go = () => { audio.currentTime = sec; tick(() => audio.play()); };
    if (audio.readyState >= 1) go(); else audio.addEventListener('loadedmetadata', go, { once: true });
  }
  const stamp = (sec) => el('button', { class: 'mt-stamp', type: 'button', title: t('meetings.play'), onclick: () => tick(() => playAt(sec)) }, clock(sec));

  function actionRow(a) {
    const meta = detail.meta; const sent = meta.sentItems?.[a.id];
    const wrap = el('div', { class: 'mt-action' });
    wrap.append(el('input', { type: 'checkbox', class: 'mt-check', 'aria-label': a.text, checked: Boolean(a.done), onchange: (e) => { a.done = e.target.checked; render(); } }),
      el('div', { class: 'mt-action-body' }, el('div', { class: `mt-action-text${a.done ? ' done' : ''}` }, a.text),
        el('div', { class: 'mt-action-meta' }, a.owner ? el('span', {}, `${t('meetings.owner')}: ${ownerLabel(a.owner, ownerNames())}`) : null, a.due ? el('span', {}, `${t('meetings.due')}: ${a.due}`) : null, Number.isFinite(a.at) ? stamp(a.at) : null)),
      sent ? el('span', { class: 'mt-sent' }, t('meetings.sentTo', { project: sent.project }), sent.taskId && openBoardCard ? el('button', { class: 'mt-link', type: 'button', onclick: () => openBoardCard(sent.taskId) }, t('meetings.openCard')) : null)
        : el('button', { class: 'mt-btn', type: 'button', 'aria-expanded': String(pickFor === a.id), onclick: () => tick(async () => { pickFor = pickFor === a.id ? null : a.id; if (pickFor) pickList = (await projects()) || []; render(); }) }, t('meetings.sendToProject')));
    if (pickFor === a.id) {
      wrap.append(el('div', { class: 'mt-picker', role: 'listbox', 'aria-label': t('meetings.pickProject') },
        pickList.length ? pickList.map((p) => el('button', { class: 'mt-pick', type: 'button', role: 'option', onclick: () => tick(async () => {
          const r = await api.sendItem(meta.id, a.id, p.id);
          pickFor = null; note = r?.ok ? '' : r?.reason === 'stale' ? t('meetings.sendStale') : t('meetings.sendFailed', { reason: r?.reason || 'failed' });
          await loadDetail(); render();
        }) }, icon('board', 14), p.name)) : el('span', { class: 'mt-hint' }, t('meetings.noProjects'))));
    }
    return wrap;
  }
  const section = (title, body) => (body ? el('section', { class: 'mt-sec' }, el('h3', { class: 'mt-h3' }, title), body) : null);
  function summaryTab() {
    const a = detail.analysis;
    if (!a) return el('div', { class: 'mt-empty' }, detail.meta.state === 'failed' ? t('meetings.analysisFailed') : t('meetings.noSummary'));
    return el('div', { class: 'mt-tabbody' },
      section(t('meetings.summary'), el('div', { class: 'mt-summary' }, ...String(a.summary || '').split(/\n{2,}/).map((p) => el('p', {}, p)))),
      a.decisions?.length ? section(t('meetings.decisions'), el('ul', { class: 'mt-ul' }, ...a.decisions.map((d) => el('li', {}, d.text, ' ', Number.isFinite(d.at) ? stamp(d.at) : null)))) : null,
      a.action_items?.length ? section(t('meetings.actions'), el('div', {}, ...a.action_items.map(actionRow))) : null,
      a.open_questions?.length ? section(t('meetings.questions'), el('ul', { class: 'mt-ul' }, ...a.open_questions.map((d) => el('li', {}, d.text, ' ', Number.isFinite(d.at) ? stamp(d.at) : null)))) : null);
  }
  function chanButton(c) {
    const pick = () => { filt = c; if (c !== 'all') { ch = c; if (audio) { const at = audio.currentTime; tick(() => playAt(at, c)); } } render(); };
    return el('button', { class: `mt-segbtn${filt === c ? ' on' : ''}`, type: 'button', 'aria-pressed': String(filt === c), onclick: pick }, c === 'all' ? t('meetings.all') : c === 'mic' ? t('meetings.me') : t('meetings.others'));
  }
  const failNote = (r) => (r && r.ok === false ? (r.error === 'busy' ? t('meetings.errBusy') : t('meetings.errEdit')) : '');
  /** Runs an edit, refreshes, and shows a message when the backend refused it. */
  const edit = (fn) => tick(async () => { segPick = -1; const msg = failNote(await fn()); await refresh(); note = msg; render(); });
  const fix = edit;
  /** The speaker label of a system segment is a button: it opens the picker to reassign or remove just this segment. */
  function segWho(s) {
    const label = speakerName(s.ch, effSpk(s));
    if (s.ch !== 'system') return el('span', { class: 'mt-who' }, label);
    return el('button', { class: `mt-who mt-who-btn${s.spkManual > 0 ? ' manual' : ''}`, type: 'button', title: t('meetings.segSpeaker'), 'aria-expanded': String(segPick === s.i), onclick: () => { segPick = segPick === s.i ? -1 : s.i; render(); } }, label);
  }
  function segPicker(s) {
    const id = detail.meta.id;
    return el('div', { class: 'mt-picker mt-seg-picker', role: 'listbox', 'aria-label': t('meetings.segSpeaker') },
      ...spkIds().map((n) => el('button', { class: 'mt-pick', type: 'button', role: 'option', 'aria-selected': String(effSpk(s) === n), onclick: () => fix(() => api.setSegmentSpeaker(id, s.i, n, s.start)) }, speakerName('system', n))),
      el('button', { class: 'mt-pick', type: 'button', onclick: () => fix(() => api.setSegmentSpeaker(id, s.i, -1, s.start)) }, t('meetings.segRemove')),
      s.spkManual ? el('button', { class: 'mt-pick', type: 'button', onclick: () => fix(() => api.setSegmentSpeaker(id, s.i, null, s.start)) }, t('meetings.segReset')) : null);
  }
  function transcriptTab() {
    const all = (detail.transcript?.segments || []).map((s, i) => ({ ...s, i })).filter((s) => !s.dup && (filt === 'all' || s.ch === filt));
    const removed = all.filter((s) => s.spkManual === -1);
    const segs = all.filter((s) => showRemoved ? s.spkManual === -1 || !isHidden(s) : !isHidden(s));
    const q = find.trim().toLowerCase();
    const shown = q ? segs.filter((s) => s.text.toLowerCase().includes(q)) : segs;
    const both = (detail.meta.channels || []).length > 1;
    return el('div', { class: 'mt-tabbody' },
      el('div', { class: 'mt-row' },
        el('input', { class: 'mt-input mt-grow', type: 'search', id: 'mt-find', value: find, placeholder: t('meetings.search'), 'aria-label': t('meetings.search'),
          oninput: (e) => { find = e.target.value; const pos = e.target.selectionStart; render(); const n = root.querySelector('#mt-find'); n?.focus(); n?.setSelectionRange(pos, pos); } }),
        both ? el('div', { class: 'mt-seg', role: 'group', 'aria-label': t('meetings.channel') }, ...['all', 'mic', 'system'].map(chanButton)) : null),
      removed.length ? el('button', { class: 'mt-link', type: 'button', id: 'mt-show-removed', 'aria-pressed': String(showRemoved), onclick: () => { showRemoved = !showRemoved; render(); } }, showRemoved ? t('meetings.hideRemoved') : t('meetings.showRemoved', { n: removed.length })) : null,
      el('div', { class: 'mt-segs' }, shown.length ? shown.map((s) => (s.spkManual === -1 ? el('div', { class: `mt-seg-row mt-ch-${s.ch} mt-removed` }, stamp(s.start), el('span', { class: 'mt-text' }, s.text), el('button', { class: 'mt-pick', type: 'button', onclick: () => edit(() => api.setSegmentSpeaker(detail.meta.id, s.i, null, s.start)) }, t('meetings.segRestore')))
        : el('div', { class: `mt-seg-row mt-ch-${s.ch}` }, stamp(s.start), segWho(s), el('span', { class: 'mt-text' }, s.text), segPick === s.i ? segPicker(s) : null)))
        : el('div', { class: 'mt-empty' }, t('meetings.noTranscript'))));
  }
  function screenTab() {
    const list = detail.screen || [];
    const why = detail.meta.screenText;
    const mm = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    return el('div', { class: 'mt-tabbody' },
      why === 'denied' ? el('div', { class: 'mt-hint' }, t('meetings.screen.denied')) : why === 'unavailable' ? el('div', { class: 'mt-hint' }, t('meetings.screen.unavailable')) : null,
      list.length ? el('div', { class: 'mt-hint' }, t('meetings.screen.note', { n: list.length })) : el('div', { class: 'mt-empty' }, t('meetings.screen.empty')),
      ...list.map((e) => el('details', { class: 'mt-screen-item' }, el('summary', {}, `${mm(e.t)}  ${String(e.text).split('\n')[0].slice(0, 90)}`), el('pre', { class: 'mt-screen-text' }, e.text))));
  }
  function askTab() {
    const input = el('input', { class: 'mt-input mt-grow', id: 'mt-ask', placeholder: t('meetings.askHint'), 'aria-label': t('meetings.askHint') });
    const go = () => tick(async () => {
      const q = input.value.trim(); if (!q || askBusy) return;
      askBusy = true; render();
      const r = await api.ask(detail.meta.id, q).catch(() => ({ ok: false }));
      detail.qa = [...(detail.qa || []), { q, a: r?.ok ? r.a : t('meetings.askFailed'), at: Date.now() }];
      askBusy = false; render();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    const cite = (text) => String(text).split(/(\[\d{1,2}:\d{2}(?::\d{2})?\])/).map((p) => {
      const m = /^\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]$/.exec(p);
      if (!m) return p;
      const sec = m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
      return el('button', { class: 'mt-stamp', type: 'button', onclick: () => tick(() => playAt(sec)) }, m[0].slice(1, -1));
    });
    return el('div', { class: 'mt-tabbody' }, el('div', { class: 'mt-qa' }, ...(detail.qa || []).map((x) => el('div', { class: 'mt-qa-item' }, el('div', { class: 'mt-q' }, x.q), el('div', { class: 'mt-a' }, ...cite(x.a))))),
      askBusy ? el('div', { class: 'mt-hint' }, t('meetings.asking')) : null,
      el('div', { class: 'mt-row' }, input, el('button', { class: 'mt-btn mt-primary', type: 'button', disabled: askBusy, onclick: go }, t('meetings.ask'))));
  }
  function detailMenu() {
    const m = detail.meta; const run = (fn) => () => { menuOpen = false; edit(fn); };
    const item = (label, fn, cls = '') => el('button', { class: `mt-menu-item ${cls}`, type: 'button', role: 'menuitem', onclick: fn }, label);
    return el('div', { class: 'mt-menu', role: 'menu' },
      item(t('meetings.renameSpeakers'), () => { menuOpen = false; spkOpen = true; spkCountPick = null; render(); }),
      item(t('meetings.reanalyze'), run(() => api.reanalyze(m.id))),
      item(t('meetings.retranscribe'), run(() => api.retranscribe(m.id))),
      item(t('meetings.retranscribeAuto'), run(() => api.retranscribe(m.id, 'auto'))),
      item(t('meetings.retranscribeTr'), run(() => api.retranscribe(m.id, 'tr'))),
      item(t('meetings.retranscribeEn'), run(() => api.retranscribe(m.id, 'en'))),
      item(t('meetings.exportMd'), run(() => api.exportMd(m.id))),
      m.source !== 'phone' ? item(t('meetings.reveal'), run(() => api.reveal(m.id))) : null,
      item(t('meetings.delete'), () => { menuOpen = false; if (confirm(t('meetings.deleteConfirm', { title: m.title }))) tick(async () => { await api.remove(m.id); sel = null; detail = null; await refresh(); }); }, 'danger'));
  }
  /** Inline speaker panel (Electron has no window.prompt): rename Me / Others / each detected speaker, and re-run detection with an optional count. */
  function speakersPanel() {
    const m = detail.meta; const hasSys = (m.channels || []).includes('system');
    const inp = (value) => el('input', { class: 'mt-input', value });
    const meIn = inp(speakerName('mic'));
    const othersIn = hasSys ? inp(speakerName('system')) : null;
    const nIns = spkIds().map((n) => [n, inp(speakerName('system', n))]);
    const countIn = el('select', { class: 'mt-input', id: 'mt-spk-count', 'aria-label': t('meetings.speakerCount') }, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => el('option', { value: String(n), selected: (spkCountPick ?? m.speakerCount ?? 0) === n }, n ? String(n) : t('meetings.speakerAuto'))));
    countIn.onchange = () => { spkCountPick = Number(countIn.value) || 0; };
    const apply = edit;
    const toggleOut = (n, out) => apply(() => api.setExcludedSpeakers(m.id, out ? [...excludedIds(), n] : excludedIds().filter((x) => x !== n)));
    const mergeRow = (n) => {
      const others = spkIds().filter((x) => x !== n);
      if (!others.length) return null;
      const sel2 = el('select', { class: 'mt-input', 'aria-label': t('meetings.mergeInto') }, ...others.map((x) => el('option', { value: String(x) }, speakerName('system', x))));
      return el('span', { class: 'mt-merge' }, sel2, el('button', { class: 'mt-btn', type: 'button', onclick: () => apply(() => api.mergeSpeakers(m.id, n, Number(sel2.value))) }, t('meetings.merge')));
    };
    const save = () => tick(async () => {
      // store only names the user changed: a field left at the localized default means no entry
      const custom = (value, fallback) => (value.trim() && value.trim() !== fallback ? value : '');
      await api.setSpeakers(m.id, { me: custom(meIn.value, t('meetings.me')), ...(othersIn ? { others: custom(othersIn.value, t('meetings.others')) } : {}) });
      if (nIns.length) await api.setSpeakerNames(m.id, Object.fromEntries(nIns.map(([n, i]) => [n, custom(i.value, t('meetings.speakerN', { n }))])));
      spkOpen = false; await refresh();
    });
    const redo = () => edit(async () => { const r = await api.rediarize(m.id, Number(countIn.value) || 0); if (r?.ok !== false) { spkOpen = false; spkCountPick = null; } return r; });
    return el('div', { class: 'mt-start', id: 'mt-spk-panel' },
      el('label', { class: 'mt-field' }, t('meetings.speakerMe'), meIn),
      othersIn ? el('label', { class: 'mt-field' }, t('meetings.speakerOthers'), othersIn) : null,
      ...nIns.map(([n, i]) => el('div', { class: 'mt-spk-row' }, el('label', { class: 'mt-field' }, t('meetings.renameSpeakerN', { label: t('meetings.speakerN', { n }) }), i),
        el('label', { class: 'mt-check-row' }, el('input', { type: 'checkbox', class: 'mt-check', checked: excludedIds().includes(n), onchange: (e) => toggleOut(n, e.target.checked) }), t('meetings.spkExclude')), mergeRow(n))),
      el('div', { class: 'mt-row' }, el('button', { class: 'mt-btn mt-primary', type: 'button', onclick: save }, t('meetings.speakersSave')), el('button', { class: 'mt-btn', type: 'button', onclick: () => { spkOpen = false; render(); } }, t('meetings.cancel'))),
      hasSys ? el('label', { class: 'mt-field' }, t('meetings.speakerCount'), countIn) : null,
      hasSys ? el('div', { class: 'mt-row' }, el('button', { class: 'mt-btn', id: 'mt-rediarize', type: 'button', onclick: redo }, t('meetings.rediarize'))) : null);
  }
  function renderDetail() {
    if (!detail) return [el('button', { class: 'mt-btn mt-quiet', type: 'button', onclick: back }, t('meetings.back')), el('div', { class: 'mt-empty' }, t('meetings.gone'))];
    const m = detail.meta; const d = new Date(m.createdAt);
    const titleIn = el('input', { class: 'mt-title-in', value: m.title || '', 'aria-label': t('meetings.titleLabel'),
      onchange: (e) => tick(async () => { await api.rename(m.id, e.target.value.trim() || m.title); await refresh(); }) });
    const lang = m.detectedLang || (m.lang !== 'auto' ? m.lang : '');
    return [
      el('div', { class: 'mt-head' }, el('button', { class: 'mt-btn mt-quiet', type: 'button', onclick: back }, `‹ ${t('meetings.back')}`), el('span', { class: 'mt-spacer' }),
        el('div', { class: 'mt-menu-wrap' }, el('button', { class: 'mt-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': String(menuOpen), onclick: () => { menuOpen = !menuOpen; render(); } }, '⋯'), menuOpen ? detailMenu() : null)),
      titleIn,
      el('div', { class: 'mt-meta' }, `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
        m.durationMs ? ` · ${clock(m.durationMs / 1000)}` : '', ` · ${t(`meetings.source.${m.source}`)}`, lang ? ` · ${lang.toUpperCase()}` : '', ' ', chip(m)),
      m.state === 'failed' && m.error ? el('div', { class: 'mt-warn' }, t(`meetings.error.${m.error}`), ' ', el('button', { class: 'mt-link', type: 'button', onclick: () => edit(() => api.reanalyze(m.id)) }, t('meetings.rerun'))) : null,
      m.analysisStale && m.state === 'ready' ? el('div', { class: 'mt-warn', id: 'mt-stale' }, t('meetings.stale'), ' ', el('button', { class: 'mt-btn', id: 'mt-reanalyze', type: 'button', onclick: () => edit(() => api.reanalyze(m.id)) }, t('meetings.reanalyzeNow'))) : null,
      note ? el('div', { class: 'mt-warn' }, note) : null,
      spkOpen ? speakersPanel() : null,
      el('div', { class: 'mt-tabs', role: 'tablist' }, ...['summary', 'transcript', 'ask', ...((detail.screen?.length || ['denied', 'unavailable'].includes(detail.meta.screenText)) ? ['screen'] : [])].map((k) => el('button', { class: `mt-tab${tab === k ? ' on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; render(); } }, t(`meetings.tab.${k}`)))),
      tab === 'summary' ? summaryTab() : tab === 'transcript' ? transcriptTab() : tab === 'screen' ? screenTab() : askTab(),
    ];
  }

  function render() {
    const keep = root.querySelector('.mt-scroll')?.scrollTop || 0;
    const snap = snapshotEditables(root, document.activeElement);
    root.replaceChildren(el('div', { class: 'mt-scroll' }, ...(sel ? renderDetail() : renderList())));
    const sc = root.querySelector('.mt-scroll'); if (sc) sc.scrollTop = keep;
    restoreEditables(root, snap);
  }

  // live updates: the list row, the recording state and (only while this view is visible) the level meters
  const off = [];
  off.push(api.onChange?.(() => tick(async () => { await loadList(); if (sel) await loadDetail(); render(); })));
  off.push(api.onState?.((s) => {
    const prev = rec;
    rec = s || { recording: false };
    const action = recStateAction(prev, rec);
    if (action === 'render') {
      if (rec.recording !== !!prev.recording) { level = { mic: -90, system: -90 }; tick(() => api.watchLevels?.(rec.recording)); }
      render();
    } else if (action === 'timer') { const n = root.querySelector('#mt-timer'); if (n) n.textContent = timer(rec.elapsedMs); else if (!sel) render(); }
  }));
  off.push(api.onLevel?.((l) => { level = l || level; root.querySelectorAll('.mt-meter-fill').forEach((n, i) => { if (i < 2 && rec.recording) n.style.width = `${Math.round(meterFill(i ? level.system : level.mic) * 100)}%`; }); }));
  timers.push(setInterval(() => { if (list.some((m) => ACTIVE.has(m.state) && m.state !== 'recording') && !sel) tick(async () => { await loadModels(); }); }, 5000));
  tick(refresh);

  return { el: root, refresh, destroy() { off.forEach((f) => { if (typeof f === 'function') f(); }); timers.forEach(clearInterval); tick(() => api.watchLevels?.(false)); audio?.pause(); } };
}

/**
 * The title-bar REC pill: red `REC 12:31` while a recording runs (from every view); a click opens Meetings. It also sets
 * body.meeting-recording, which pulses the dot on the sidebar row.
 * @param {{ button: HTMLElement | null, api: any, t: (k: string, v?: any) => string, open: () => void }} o
 */
export function mountRecPill({ button, api, t, open }) {
  if (!button || !api?.onState) return null;
  const label = document.createElement('span');
  button.replaceChildren(el('span', { class: 'rec-dot' }), label);
  button.addEventListener('click', () => open());
  const apply = (s) => {
    const on = Boolean(s?.recording);
    button.hidden = !on;
    document.body.classList.toggle('meeting-recording', on);
    button.classList.toggle('paused', on && Boolean(s.paused));
    label.textContent = on ? `${t('meetings.rec')} ${clock((s.elapsedMs || 0) / 1000)}` : '';
    button.title = on ? t('meetings.recTitle') : '';
  };
  api.onState(apply);
  return { apply };
}
