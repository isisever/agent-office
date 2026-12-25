// Device link UI (contract v3.28): the "Devices" section under Accounts and the remote desks merged into the office
// data. Remote projects are rows in PROJECTS (renderer/hq-board.js). Kept apart from sidebar.js on purpose.
import { onLang, t } from './i18n.js';
import { encodeText, toSvg } from '../src/qrcodegen/qrcodegen.mjs';
import { phoneAddBlocker, phoneAddOutcome } from '../src/phone-add.mjs';

/** @param {string} tag @param {Record<string, any>} [attrs] @param {...any} children @returns {HTMLElement} */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
/** @param {Event} e */
const val = (e) => /** @type {HTMLInputElement} */ (e.target).value;
/** Incoming handoff id → the MCP server names unchecked on its card. */
const hoNoMcp = new Map();

/** The sender's confirm dialog with one checkbox per MCP server; answers with the checked names, or null. */
function askMcpPick(api, ask) {
  const boxes = ask.servers.map((/** @type {any} */ s) => h('input', { type: 'checkbox', class: 'sb-check', checked: s.checked, value: s.name }));
  const dlg = /** @type {HTMLDialogElement} */ (/** @type {unknown} */ (h('dialog', { class: 'sb-mcp-pick' },
    h('div', {}, ask.message),
    h('div', { class: 'sb-note' }, ask.detail),
    h('div', { class: 'sb-note' }, ask.title),
    ...boxes.map((b) => h('label', { class: 'sb-note' }, b, ` ${b.value}`)),
    h('div', { class: 'sb-row' },
      h('button', { class: 'sb-ho-btn', onclick: () => dlg.close('go') }, ask.go),
      h('button', { class: 'sb-ho-btn', onclick: () => dlg.close('') }, ask.cancel)))));
  dlg.addEventListener('close', () => {
    api.link.mcpPicked(ask.id, dlg.returnValue === 'go' ? boxes.filter((b) => b.checked).map((b) => b.value) : null);
    dlg.remove();
  });
  document.body.append(dlg);
  dlg.showModal();
}
/** Incoming handoff ids already answered from this window (a second click must not open a second folder picker). */
const hoClicked = new Set();

/**
 * The phone pairing link the QR carries (ios-ctl): the 5-word code joined by '-', this desktop's name and its Noise
 * public key (64 hex). Every value is percent-encoded, so URLSearchParams and URLComponents read it the same way.
 * @param {string} code @param {string} name @param {string} pub
 */
export function phonePairUrl(code, name, pub) {
  const words = String(code || '').trim().split(/[\s-]+/).filter(Boolean).join('-');
  const q = [['v', '1'], ['c', words], ['n', String(name || '')], ['k', String(pub || '')], ['caps', 'ctl']];
  return `agentoffice://pair?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

/** The QR of a text as an element (an inline SVG made from the module matrix only). @param {string} text */
function qrElement(text) {
  const el = h('div', { class: 'sb-qr', role: 'img', 'aria-label': t('devices.phones.qrLabel') });
  try { el.innerHTML = toSvg(encodeText(text).modules, { border: 4 }); } catch (e) { console.error(e); }
  return el;
}

/** A small popup (the .sb-modal look of sidebar.js): title, body, one Close button; Escape or a click outside closes. */
function popup(/** @type {string} */ title, /** @type {HTMLElement[]} */ body) {
  const close = () => back.remove();
  const back = h('div', {
    class: 'sb-modal-backdrop',
    onmousedown: (/** @type {Event} */ e) => { if (e.target === back) close(); },
    onkeydown: (/** @type {KeyboardEvent} */ e) => { e.stopPropagation(); if (e.key === 'Escape') close(); },
  },
  h('div', { class: 'sb-modal sb-modal-global', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sb-modal-head' }, h('span', {}, title), h('button', { class: 'sb-x', title: t('sidebar.close'), onclick: close }, '×')),
    h('div', { class: 'sb-modal-body' }, body),
    h('div', { class: 'sb-modal-foot' }, h('button', { class: 'sb-btn primary', onclick: close }, t('sidebar.close')))));
  document.body.append(back);
  /** @type {HTMLElement | null} */ (back.querySelector('input, button.primary'))?.focus();
}

/**
 * @param {HTMLElement} sidebarEl the #sidebar element (already mounted by sidebar.js)
 * @param {any} api window.agentOffice
 * @param {{ onMachines?: () => void }} [o] onMachines: the Machines button (v3.32)
 */
export function mountDevices(sidebarEl, api, { onMachines = () => {} } = {}) {
  api.link.onMcpPick?.((/** @type {any} */ ask) => askMcpPick(api, ask));
  const watchers = new Set(); // v3.32 the Machines panel redraws on every view
  /** @type {any} */
  let view = { name: '', devices: [], remotes: [], outgoing: [], pairing: null, error: null };
  let rdOnPair = false;   // v3.212 the pairing checkbox (never remembered: each pairing asks again)
  let joinState = /** @type {{ busy: boolean, error: string }} */ ({ busy: false, error: '' });
  // v3.106 a reset of unreadable keys: 'done' / 'back' (a start again worked, nothing reset) show a one-line notice,
  // any other text is why it failed
  let resetState = '';
  let editing = /** @type {string | null} */ (null);
  // Add phone: why the last click showed nothing (a key under devices.phones.problem, plus the main process's detail)
  let phoneProblem = /** @type {{ key: string, detail: string } | null} */ (null);

  const section = h('details', { class: 'sb-devices sb-panel', id: 'sb-devices' });   // a panel like the sidebar's others (v3.43)
  try { /** @type {HTMLDetailsElement} */ (section).open = localStorage.getItem('ao.panel.devices') === '1'; } catch {}
  section.addEventListener('toggle', () => { try { localStorage.setItem('ao.panel.devices', /** @type {HTMLDetailsElement} */ (section).open ? '1' : '0'); } catch {} });
  sidebarEl.querySelector('.sb-accounts')?.after(section);

  // v3.100 a project whose session a paired device reads right now says so on its row. PROJECTS is drawn by sidebar.js:
  // a style rule keyed by the row's data-id survives its redraws.
  const readStyle = document.createElement('style');
  document.head.append(readStyle);
  const cssText = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9 ]/gu, (c) => `\\${(c.codePointAt(0) || 32).toString(16)} `);
  function markReaders() {
    /** @type {Map<string, string[]>} */ const by = new Map();
    for (const r of /** @type {any[]} */ (view.sessReaders || [])) by.set(r.project, [...new Set([...(by.get(r.project) || []), String(r.device)])]);
    readStyle.textContent = [...by].map(([id, names]) => `#sb-projects li.sb-proj[data-id="${window.CSS.escape(id)}"] .sb-name::after { content: " \\b7  ${cssText(t('devices.sessionRead', { device: names.join(', ') }))}"; font-size: 11px; opacity: .8; }`).join('\n');
  }

  // v3.212 one-time "Turn on remote control?" for machines paired before the feature: the switch stays OFF unless chosen here.
  function maybeRdNotice() {
    let seen = true; try { seen = localStorage.getItem('rdNoticeSeen') === '1'; } catch { /* no storage: skip */ }
    const own = view.devices.filter((/** @type {any} */ d) => d.own && !d.allowRemoteDesktop);
    if (seen || !own.length || typeof api.link?.setAllowRemoteDesktop !== 'function') return;
    try { localStorage.setItem('rdNoticeSeen', '1'); } catch { /* ignore */ }
    popup(t('devices.rdNoticeTitle'), [
      h('div', { class: 'sb-note' }, t('devices.rdNoticeBody')),
      ...own.map((/** @type {any} */ d) => h('button', { class: 'sb-btn sb-rd-enable', onclick: (/** @type {Event} */ e) => { apply(api.link.setAllowRemoteDesktop(d.id, true)); /** @type {HTMLElement} */ (e.target).setAttribute('disabled', ''); } }, t('devices.rdNoticeOn', { name: d.name }))),
      h('div', { class: 'sb-note' }, t('devices.rdNoticeLater')),
    ]);
  }
  function renderDevices() {
    markReaders();
    setTimeout(maybeRdNotice, 0);
    const wasOpen = /** @type {HTMLDetailsElement} */ (section).open;
    // v3.101 a paired device is the person's own computer: one control (Pause) and Remove. Handoffs and account
    // sign-in keep their own opt-ins (off by default).
    const perms = (/** @type {any} */ d) => [
      ['allowHandoff', 'allowHandoff', 'setAllowHandoff', 'sb-dev-handoff'], ['allowAccounts', 'allowAccounts', 'setAllowAccounts', 'sb-dev-accounts'], ['allowRemoteDesktop', 'allowRemoteDesktop', 'setAllowRemoteDesktop', 'sb-dev-rd'],
    ].map(([label, field, call, cls]) => ({ label, field, call, cls, on: Boolean(d[field]) }));
    const removeDevice = (/** @type {any} */ d) => { if (confirm(t('devices.removeConfirm', { name: d.name }))) apply(api.link.remove(d.id)); };
    const openPerms = (/** @type {any} */ d) => {
      popup(t('devices.permissions', { name: d.name }), [
        h('div', { class: 'sb-note' }, `${d.name} · ${t(d.online ? 'devices.online' : 'devices.offline')}`),
        h('div', { class: 'sb-note sb-dev-own' }, t('devices.ownNote')),
        h('label', { class: 'sb-botcolor sb-langrow' },
          h('span', {}, t('devices.pause')),
          h('input', { type: 'checkbox', class: 'sb-check sb-dev-pause', checked: d.own === false, onchange: (/** @type {Event} */ e) => apply(api.link.setPaused(d.id, /** @type {HTMLInputElement} */ (e.target).checked)) })),
        h('div', { class: 'sb-note' }, t('devices.pauseHint')),
        ...perms(d).map((x) => h('label', { class: 'sb-botcolor sb-langrow' },
          h('span', {}, t(`devices.${x.label}`)),
          h('input', { type: 'checkbox', class: 'sb-check ' + x.cls, checked: x.on, onchange: (/** @type {Event} */ e) => apply(api.link[x.call](d.id, /** @type {HTMLInputElement} */ (e.target).checked)) }))),
        ...(typeof api.link?.setShareClipboard === 'function' ? [h('label', { class: 'sb-botcolor sb-langrow' },
          h('span', {}, t('devices.rdShareClipboard')),
          h('input', { type: 'checkbox', class: 'sb-check sb-dev-rdclip', checked: d.shareClipboard !== false, onchange: (/** @type {Event} */ e) => apply(api.link.setShareClipboard(d.id, /** @type {HTMLInputElement} */ (e.target).checked)) }))] : []),
        h('div', { class: 'sb-note' }, t('devices.ownHint')),
        h('button', { class: 'sb-btn sb-dev-remove', onclick: () => removeDevice(d) }, t('devices.remove')),
      ]);
    };
    const list = view.devices.map((/** @type {any} */ d) => h('li', { class: 'sb-dev' + (d.online ? ' online' : '') },
      h('div', { class: 'sb-dev-top' },
        h('span', { class: 'sb-adot', title: t(d.online ? 'devices.online' : 'devices.offline') }),
        editing === d.id
          ? h('input', { class: 'sb-dev-name', value: d.name, maxlength: 40, onchange: (/** @type {Event} */ e) => { editing = null; apply(api.link.rename(d.id, val(e))); }, onblur: () => { editing = null; render(); } })
          : h('span', { class: 'sb-name', title: `${t(d.online ? 'devices.online' : 'devices.offline')} · ${new Date(d.addedAt).toLocaleDateString()}` }, d.name),
        h('button', { class: 'sb-x sb-gear', title: t('devices.permissionsTitle'), onclick: () => openPerms(d) }, '⚙'),
        h('button', { class: 'sb-x', title: t('devices.rename'), onclick: () => { editing = d.id; render(); } }, '✎'),
        h('button', { class: 'sb-x', title: t('devices.remove'), onclick: () => removeDevice(d) }, '×'),
      ),
      h('div', { class: 'sb-dev-sub' + (d.own === false ? ' paused' : '') }, t(d.online ? 'devices.online' : 'devices.offline'), ' · ', t(d.own === false ? 'devices.paused' : 'devices.own')),
      // v3.97 what that machine says about tasks sent from here (nothing for an older Agent Office there)
      d.online && typeof d.trustsUs === 'boolean' ? h('div', { class: 'sb-note' }, t(d.trustsUs ? 'devices.trustsUsOn' : 'devices.trustsUsOff')) : null,
      d.online && d.v === 1 ? h('div', { class: 'sb-note warn' }, t('devices.updateThere', { device: d.name })) : null,
    ));
    // v3.29 handoffs: offers waiting for an answer, transfers in progress, projects handed off from here
    const pct = (/** @type {number} */ a, /** @type {number} */ b) => (b ? Math.min(100, Math.floor((a / b) * 100)) : 0);
    const ho = view.handoffs || { out: [], in: [] };
    const answer = (/** @type {string} */ id, /** @type {boolean} */ yes) => {
      if (hoClicked.has(id)) return;
      hoClicked.add(id);
      for (const b of document.querySelectorAll(`#sb-ho-${id} button`)) /** @type {HTMLButtonElement} */ (b).disabled = true;
      const names = view.handoffs.in.find((/** @type {any} */ x) => x.id === id)?.mcp?.names || [];
      apply(api.link.handoffAnswer(id, yes, names.filter((/** @type {string} */ n) => !hoNoMcp.get(id)?.has(n))));
    };
    const incoming = ho.in.map((/** @type {any} */ x) => h('div', { class: 'sb-handoff', id: `sb-ho-${x.id}` },
      h('div', { class: 'sb-note' }, t('devices.handoff.offer', { device: x.deviceName, project: x.name })),
      x.stage === 'asking' ? h('div', { class: 'sb-note sb-ho-target', title: x.target || x.dir }, x.target ? t('devices.handoff.target', { dir: x.target }) : t('devices.handoff.targetAsk')) : null,
      x.stage === 'asking' && x.mcp?.names.length
        ? h('div', {}, h('div', { class: 'sb-note' }, t('devices.handoff.includeMcp')), ...x.mcp.names.map((/** @type {string} */ name) => h('label', { class: 'sb-note' },
          h('input', {
            type: 'checkbox', class: 'sb-check', checked: !hoNoMcp.get(x.id)?.has(name),
            onchange: (e) => { const off = hoNoMcp.get(x.id) || new Set(); if (e.target.checked) off.delete(name); else off.add(name); hoNoMcp.set(x.id, off); },
          }), ` ${name}`)))
        : null,
      x.stage === 'asking' && x.mcp?.skipped.length ? h('div', { class: 'sb-note' }, t('devices.handoff.mcpSkipped', { names: x.mcp.skipped.join(', ') })) : null,
      x.stage === 'asking'
        ? h('div', { class: 'sb-row' },
          // one answer per offer: both buttons go grey on the first click (no second folder picker)
          h('button', { class: 'sb-ho-btn', disabled: x.answered || hoClicked.has(x.id), onclick: () => answer(x.id, true) }, t('devices.handoff.accept')),
          h('button', { class: 'sb-ho-btn', disabled: x.answered || hoClicked.has(x.id), onclick: () => answer(x.id, false) }, t('devices.handoff.decline')))
        : h('div', { class: 'sb-note' }, x.stage === 'receiving' ? t('devices.handoff.receiving', { pct: pct(x.got, x.total) }) : t('devices.handoff.applying'))));
    const outgoing = ho.out.map((/** @type {any} */ x) => h('div', { class: `sb-note ho-${x.stage}` },
      `${t('devices.handoff.out', { project: x.name, device: x.deviceName })} — `,
      x.stage === 'sending' ? t('devices.handoff.sending', { pct: pct(x.sent, x.total) }) : x.stage === 'failed' ? t('devices.handoff.failed', { reason: t(`main.handoffReason.${x.reason}`) }) : t(`devices.handoff.${x.stage}`)));
    const queued = (view.queuedHandoffs || []).map((/** @type {any} */ q) => h('div', { class: 'sb-handoff' },
      h('div', { class: 'sb-note' }, t('devices.handoff.queued', { project: q.project, device: q.deviceName })),
      h('div', { class: 'sb-row' }, h('button', { class: 'sb-ho-btn', onclick: () => api.link.handoffUnqueue(q.projectId) }, t('devices.handoff.queuedCancel')))));
    const owners = (view.owners || []).map((/** @type {any} */ o) => o.unknown
      ? h('div', { class: 'sb-handoff' },
        h('div', { class: 'sb-note warn', title: o.dir }, t('devices.handedOffUnknown', { project: o.project, device: o.deviceName })),
        h('div', { class: 'sb-row' },
          h('button', { class: 'sb-ho-btn', disabled: !o.online, title: o.online ? '' : t('devices.handoff.askOffline'), onclick: () => apply(api.link.handoffAsk(o.dir)) }, t('devices.handoff.askAgain')),
          h('button', { class: 'sb-ho-btn', onclick: () => apply(api.link.handoffKeep(o.dir)) }, t('devices.handoff.keepHere'))))
      : h('div', { class: 'sb-note', title: o.dir }, t('devices.handedOff', { project: o.project, device: o.deviceName })));
    const p = view.pairing;
    const phonePairing = p?.kind === 'controller';   // ios-ctl: a phone's code shows as a QR under Phones, not here
    const pairing = p?.code && !phonePairing
      ? h('div', { class: 'sb-pair' },
        h('div', { class: 'sb-pair-code', id: 'sb-pair-code' }, p.code),
        h('div', { class: 'sb-note' }, t('devices.codeHint', { min: Math.max(0, Math.ceil((p.expiresAt - Date.now()) / 60000)) })),
        h('button', { class: 'sb-x', onclick: () => apply(api.link.cancel()) }, t('devices.cancel')))
      : h('button', { class: 'sb-add', id: 'sb-dev-add', disabled: Boolean(view.error && view.error !== 'off' && !view.canRetry), onclick: () => {
        const reset = consentToReset();
        if (reset === null) return;
        apply(api.link.invite({ reset }).then((/** @type {any} */ v) => { noteReset(v); return v; }));
      } }, t('devices.add'));
    // v3.212 asked before pairing, default unchecked: lets the machine you pair with control this one
    const rdPair = h('label', { class: 'sb-botcolor sb-langrow sb-rd-onpair-row' },
      h('span', {}, t('devices.rdOnPair')),
      h('input', { type: 'checkbox', class: 'sb-check sb-rd-onpair', checked: rdOnPair, onchange: (/** @type {Event} */ e) => { rdOnPair = /** @type {HTMLInputElement} */ (e.target).checked; api.link.setRdOnPair?.(rdOnPair); } }));
    const join = h('form', { class: 'sb-join', onsubmit: (/** @type {Event} */ e) => {
      e.preventDefault();
      const reset = consentToReset();
      if (reset === null) return;
      const input = /** @type {HTMLInputElement} */ (/** @type {HTMLFormElement} */ (e.target).elements.namedItem('code'));
      joinState = { busy: true, error: '' };
      render();
      api.link.join(input.value, { reset }).then((/** @type {any} */ r) => { joinState = { busy: false, error: r.ok ? '' : r.error }; noteReset(r); view = r.view; render(); });
    } },
    h('input', { name: 'code', id: 'sb-join-code', placeholder: t('devices.enterCode'), autocomplete: 'off', spellcheck: 'false', disabled: joinState.busy }),
    h('button', { class: 'sb-x', type: 'submit', disabled: joinState.busy }, t(joinState.busy ? 'devices.pairing' : 'devices.pair')));
    // summary and body like the sidebar's other panels (sb-head-row header, sb-panel-body content): see sidebar.js panel()
    const summary = h('summary', { class: 'sb-head sb-head-row' },
      h('span', {}, t('devices.title') + (view.devices.length ? ` (${view.devices.filter((/** @type {any} */ d) => d.online).length}/${view.devices.length})` : '')));
    const body = h('div', { class: 'sb-panel-body sb-dev-body' }, ...[
      view.error && view.error !== 'off' ? h('div', { class: 'sb-note warn' }, t(`devices.error.${view.error}`), view.errorCode ? h('div', { class: 'sb-dev-details' }, t('devices.errorDetails', { code: view.errorCode })) : null,
        view.canReset ? h('div', { class: 'sb-row' }, h('button', { class: 'sb-x', id: 'sb-dev-reset', onclick: resetLink }, t('devices.reset')))
          : view.canRetry ? h('div', { class: 'sb-row' }, h('button', { class: 'sb-x', id: 'sb-dev-retry', onclick: retryLink }, t('devices.retry'))) : null) : null,
      resetState === 'done' ? h('div', { class: 'sb-note' }, t('devices.resetDone'))
        : resetState === 'back' ? h('div', { class: 'sb-note' }, t('devices.linkBack')) : resetState ? h('div', { class: 'sb-note warn' }, t('devices.resetFailed', { reason: resetState })) : null,
      h('label', { class: 'sb-row sb-dev-self' }, h('span', {}, t('devices.thisDevice')),
        h('input', { class: 'sb-dev-name', value: view.name, maxlength: 40, onchange: (/** @type {Event} */ e) => apply(api.link.setName(val(e))) })),
      view.devices.length ? h('ul', { class: 'sb-list' }, list) : h('div', { class: 'sb-note' }, t('devices.none')),
      view.devices.length ? h('button', { class: 'sb-add sb-machines', id: 'sb-machines', onclick: () => onMachines() }, t('devices.machines')) : null,
      ...incoming, ...outgoing, queued,
      owners.length ? h('div', { class: 'sb-sub' }, t('devices.handedOffTitle')) : null, ...owners,
      h('div', { class: 'sb-dev-pair' }, pairing, p?.code && !phonePairing ? null : join, rdPair),
      joinState.error ? h('div', { class: 'sb-note warn' }, t('devices.pairFailed', { error: joinState.error })) : null,
      ...phonesPart(p, phonePairing),
    ].filter((c) => c != null));                   // replaceChildren would show a null as the text "null"
    section.replaceChildren(summary, body);
    /** @type {HTMLDetailsElement} */ (section).open = wasOpen || Boolean(p) || joinState.busy || ho.in.length > 0;
  }

  /**
   * ios-ctl Phones: the paired phones (view.phones) with Forget, and + Add phone → a QR to scan while the phone's
   * code is open.
   * @param {any} p view.pairing @param {boolean} phonePairing
   */
  function phonesPart(p, phonePairing) {
    const phones = /** @type {any[]} */ (view.phones || []);
    const forget = (/** @type {any} */ ph) => { if (confirm(t('devices.phones.forgetConfirm', { name: ph.name }))) apply(api.link.remove(ph.id)); };
    const rows = phones.map((ph) => h('li', { class: 'sb-dev sb-phone' + (ph.online ? ' online' : '') },
      h('div', { class: 'sb-dev-top' },
        h('span', { class: 'sb-adot', title: t(ph.online ? 'devices.online' : 'devices.offline') }),
        h('span', { class: 'sb-name', title: `${t(ph.online ? 'devices.online' : 'devices.offline')} · ${new Date(ph.addedAt).toLocaleDateString()}` }, ph.name),
        ph.push && ph.push !== 'none' ? h('label', { class: 'sb-phone-push', title: t('devices.phones.pushHint') }, h('input', { type: 'checkbox', class: 'sb-check sb-phone-push-on', checked: ph.push === 'on', onchange: (/** @type {Event} */ e) => apply(api.link.setPush?.(ph.id, /** @type {HTMLInputElement} */ (e.target).checked)) }), ` ${t('devices.phones.push')}`) : null,
        h('button', { class: 'sb-x sb-phone-forget', onclick: () => forget(ph) }, t('devices.phones.forget')))));
    const relayRow = typeof api.prefs?.get === 'function' ? h('label', { class: 'sb-note sb-push-relay' }, `${t('devices.phones.pushRelay')} `,
      h('input', { class: 'sb-dev-name sb-push-relay-url', type: 'url', placeholder: 'https://', onchange: (/** @type {Event} */ e) => { api.prefs.set({ pushRelayUrl: /** @type {HTMLInputElement} */ (e.target).value.trim() }); } })) : null;
    if (relayRow) Promise.resolve(api.prefs.get()).then((pr) => { const i = relayRow.querySelector('input'); if (i && pr && typeof pr.pushRelayUrl === 'string') i.value = pr.pushRelayUrl; }).catch(() => {});
    const direct = typeof api.prefs?.get === 'function' && typeof api.push?.chooseKey === 'function' ? (() => {
      const field = (/** @type {string} */ key, /** @type {string} */ label, /** @type {string} */ ph) => h('label', { class: 'sb-note sb-push-direct' }, `${label} `,
        h('input', { class: `sb-dev-name sb-apns-${key}`, type: 'text', placeholder: ph, spellcheck: false, onchange: (/** @type {Event} */ e) => {
          const input = /** @type {HTMLInputElement} */ (e.target);
          Promise.resolve(api.prefs.set({ [key]: input.value.trim() })).then((r) => {
            if (r && Array.isArray(r.apnsInvalid) && r.apnsInvalid.includes(key)) { input.value = typeof r[key] === 'string' ? r[key] : ''; setStatus({ keySet: r.apnsKeySet === true, error: 'invalid' }); }   // show what is really saved
            else if (r && typeof r[key] === 'string') input.value = r[key];   // the normalized (upper-case) value
          }).catch(() => {});
        } }));
      const status = h('span', { class: 'sb-note sb-apns-status' });
      const setStatus = (/** @type {any} */ r) => { status.textContent = t(r && r.keySet ? 'devices.phones.apnsKeyYes' : 'devices.phones.apnsKeyNo') + (r && r.error === 'invalid' ? ` - ${t('devices.phones.apnsInvalid')}` : r && r.error && r.error !== 'canceled' ? ` (${r.error})` : ''); };
      const box = h('div', { class: 'sb-push-direct-box' },
        h('div', { class: 'sb-note' }, t('devices.phones.apnsTitle')),
        field('apnsKeyId', t('devices.phones.apnsKeyId'), 'ABC123DEFG'), field('apnsTeamId', t('devices.phones.apnsTeamId'), 'ABC123DEFG'), field('apnsTopic', t('devices.phones.apnsTopic'), 'com.example.app'),
        h('button', { class: 'sb-x sb-apns-choose', onclick: () => { Promise.resolve(api.push.chooseKey()).then(setStatus).catch(() => {}); } }, t('devices.phones.apnsChoose')),
        h('button', { class: 'sb-x sb-apns-remove', onclick: () => { Promise.resolve(api.push.removeKey()).then(setStatus).catch(() => {}); } }, t('devices.phones.apnsRemove')), status);
      Promise.resolve(api.prefs.get()).then((pr) => {
        if (!pr) return;
        for (const k of ['apnsKeyId', 'apnsTeamId', 'apnsTopic']) { const i = box.querySelector(`.sb-apns-${k}`); if (i && typeof pr[k] === 'string') /** @type {HTMLInputElement} */ (i).value = pr[k]; }
        setStatus({ keySet: pr.apnsKeySet === true });
      }).catch(() => {});
      return box;
    })() : null;
    const canInvite = typeof api.link?.invitePhone === 'function';
    const blocker = phoneAddBlocker(view, canInvite);
    const addPhone = () => {
      phoneProblem = null;
      let call;
      try { call = Promise.resolve(api.link.invitePhone()); } catch (e) { call = Promise.reject(e); }
      call.then((v) => {
        const key = phoneAddOutcome(v);
        if (v) view = v;
        phoneProblem = key ? { key, detail: String(v?.phoneErrorDetail || '') } : null;
        render();
      }).catch((e) => {
        console.error(e);
        phoneProblem = { key: 'failed', detail: String(e?.message || e).slice(0, 200) };
        render();
      });
    };
    const pair = phonePairing && p.code
      ? h('div', { class: 'sb-pair sb-phone-pair' },
        qrElement(phonePairUrl(p.code, view.name, p.pub)),
        h('div', { class: 'sb-pair-code', id: 'sb-phone-code' }, p.code),
        h('div', { class: 'sb-note' }, t('devices.phones.hint', { min: Math.max(0, Math.ceil((p.expiresAt - Date.now()) / 60000)) })),
        h('button', { class: 'sb-x', onclick: () => apply(api.link.cancel()) }, t('devices.cancel')))
      : [
        h('button', { class: 'sb-add', id: 'sb-phone-add', disabled: Boolean(blocker), onclick: addPhone }, t('devices.phones.add')),
        blocker ? h('div', { class: 'sb-note warn', id: 'sb-phone-problem' }, t(`devices.phones.problem.${blocker}`))
          : phoneProblem ? h('div', { class: 'sb-note warn', id: 'sb-phone-problem' }, t(`devices.phones.problem.${phoneProblem.key}`), phoneProblem.detail ? h('div', { class: 'sb-dev-details' }, phoneProblem.detail) : null) : null,
      ];
    return [
      h('div', { class: 'sb-sub' }, t('devices.phones.title')),
      phones.length ? h('ul', { class: 'sb-list' }, rows) : h('div', { class: 'sb-note' }, t('devices.phones.none')),
      relayRow,
      direct,
      pair,
    ];
  }

  /**
   * v3.106 Before Add device / Pair: in a state a reset repairs, the same confirm as the Reset button.
   * → true (reset allowed), false (no reset needed), null (the person cancelled: do nothing).
   */
  function consentToReset() {
    if (!view.canReset) return false;
    return confirm(t('devices.resetConfirm')) ? true : null;
  }
  /** @param {any} r the answer of invite / join / reset */
  function noteReset(r) {
    if (r?.recovered) resetState = 'back';
    else if (r?.resetDone) resetState = 'done';
  }
  /** v3.106 the Reset button in the error box: main starts again first; only when that fails are the keys moved aside. */
  function resetLink() {
    if (!confirm(t('devices.resetConfirm'))) return;
    askReset({});
  }
  /** v3.106 Try again (keys-file from a transient read error): starts again, never resets. */
  function retryLink() { askReset({ retryOnly: true }); }
  /** @param {{ retryOnly?: boolean }} o */
  function askReset(o) {
    api.link.reset(o).then((/** @type {any} */ r) => {
      resetState = r.recovered ? 'back' : r.ok ? 'done' : o.retryOnly ? '' : (r.code || r.reason || 'unknown');
      view = r.view;
      render();
    }).catch((/** @type {any} */ e) => console.error(e));
  }
  function render() {
    for (const cb of watchers) cb(view);
    renderDevices();
  }
  /** @param {Promise<any>} p */
  function apply(p) { p.then((v) => { if (v) { view = v; render(); } }).catch((e) => console.error(e)); }

  api.link?.onChange((/** @type {any} */ v) => { if ((v?.devices?.length || 0) > (view?.devices?.length || 0)) { rdOnPair = false; api.link.setRdOnPair?.(false); } view = v; render(); });   // a new device = the pairing consumed the checkbox
  api.link?.get().then((/** @type {any} */ v) => { view = v; render(); }).catch(() => {});
  onLang(render);
  setInterval(() => { if (view.pairing) renderDevices(); }, 30000);
  render();
  return { view: () => view, /** @param {(v: any) => void} cb */ onView: (cb) => { watchers.add(cb); } };
}

/**
 * The office data with the remote desks added: each remote project appears as "<device> · <project>" with its
 * workers, so the office draws them next to the local ones. The boss's own sign stays local.
 * @param {any} d OfficeData @param {any} view LinkView
 */
export function mergeRemote(d, view) {
  if (!d || !view?.remotes?.length) return d;
  const projects = [...(d.projects || [])];
  const workers = [...(d.workers || [])];
  for (const r of view.remotes) {
    for (const p of r.projects) {
      const name = `${r.name} · ${p.name}`;
      projects.push({ name, working: p.working, delivered: p.delivered, isBossBusy: p.status === 'working', waiting: p.status === 'approval' ? { tool: p.tool || '', since: r.at } : null, remote: r.device });
      for (const w of r.workers.filter((/** @type {any} */ x) => x.project === p.id)) {
        workers.push({ ...w, id: `remote:${r.device.slice(0, 8)}:${w.id}`, project: name, spawnAt: w.spawnAt || r.at });
      }
    }
  }
  return { ...d, projects, workers };
}
