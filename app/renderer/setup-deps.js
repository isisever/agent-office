// First-run "Setting up" panel: shows which tools the app needs (claude, git, Git Bash), installs the missing ones
// (main: src/deps.js) and reports per-tool progress with a log tail. Opens by itself at start when something is missing,
// and from Settings → About → "Check again". OS prompts (UAC, the Xcode dialog) appear on their own.

/**
 * @param {{ api: any, t: (key: string, vars?: object) => string }} o
 * @returns {{ open: () => Promise<void> }}
 */
export function mountSetupDeps({ api, t }) {
  /** @type {HTMLElement | null} */
  let back = null;
  /** @type {Record<string, { status: string, log: string, url?: string }>} */
  let tools = {};
  let busy = false;
  let finished = false;
  let platform = '';

  /** @param {string} tag @param {Record<string, any>} [props] @param {...(Node | string)} kids */
  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'onclick') n.addEventListener('click', v); else n.setAttribute(k, v); }
    n.append(...kids);
    return n;
  }
  const name = (/** @type {string} */ id) => t(`setup.tool.${id}`);
  const label = (/** @type {string} */ id) => (id === 'gitbash' ? 'git' : id);

  function draw() {
    if (!back) return;
    const card = back.querySelector('.sd-card');
    if (!card) return;
    card.replaceChildren(
      el('div', { class: 'wn-eyebrow' }, t('setup.eyebrow')),
      el('h2', { class: 'wn-title' }, (finished ? t('setup.titleDone') : t('setup.title'))),
      el('p', { class: 'wn-body' }, (busy ? t('setup.busy') : finished && !failed() ? t('setup.allSet') : t('setup.intro'))),
      el('ul', { class: 'sd-list' }, ...Object.entries(tools).map(([id, s]) => el('li', { class: `sd-item sd-${s.status}` },
        el('span', { class: 'sd-name' }, name(id)),
        el('span', { class: 'sd-state' }, t(`setup.status.${s.status}`)),
        s.log && s.status !== 'ok' ? el('code', { class: 'sd-log' }, s.log) : '',
        s.url ? el('code', { class: 'sd-link' }, s.url) : ''))),
      el('div', { class: 'wn-foot' },
        failed() && !busy ? el('button', { type: 'button', class: 'sd-btn', onclick: () => install() }, t('setup.retry')) : '',
        el('button', { type: 'button', class: 'sd-btn', onclick: () => close() }, (busy ? t('setup.background') : t('setup.close')))));
  }
  const failed = () => Object.values(tools).some((s) => s.status === 'failed' || s.status === 'declined' || s.status === 'timeout' || s.status === 'manual' || s.status === 'missing');
  function close() { back?.remove(); back = null; }
  function show() {
    if (back) return;
    back = el('div', { class: 'wn-backdrop sd-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('setup.title') }, el('div', { class: 'wn-card sd-card' }));
    document.body.append(back);
  }

  /** @param {{ found: { id: string, found: boolean }[] }} r */
  function load(r) {
    platform = platform || '';
    tools = {};
    for (const f of r.found) tools[f.id] = { status: f.found ? 'ok' : 'missing', log: '' };
    if (platform === 'darwin' || r.found.every((f) => f.id !== 'gitbash')) delete tools.gitbash;
  }

  async function install() {
    busy = true; finished = false; draw();
    const res = await api.deps.install();
    if (res?.busy) return;
    await settle();
  }
  /** The run is over (also when another window or an earlier run finished it): re-check and redraw. */
  async function settle() {
    busy = false;
    const r = await api.deps.check();
    load(r);
    finished = true;
    draw();
    if (!r.missing.length) setTimeout(() => { if (!failed()) close(); }, 2500);
  }

  api.deps?.onEvent((/** @type {any} */ e) => {
    if (e.status === 'plan') { busy = true; for (const id of e.tools) tools[id] = { status: 'pending', log: '' }; if (e.tools.includes('git')) delete tools.gitbash; show(); draw(); return; }
    if (e.status === 'finished') { settle().catch((err) => console.error(err)); return; }
    const key = tools[e.tool] ? e.tool : label(e.tool);
    const cur = tools[key] || (tools[key] = { status: 'pending', log: '' });
    cur.status = e.status === 'done' ? 'ok' : e.status;
    if (e.log) cur.log = e.log;
    if (e.url) cur.url = e.url;
    draw();
  });
  api.deps?.onNeeded(async (/** @type {any} */ r) => {
    platform = r.platform;
    load(r); show(); draw();
    if (r.auto) install();
  });

  /** Settings → "Check again": detect, show the result, install what is missing. */
  async function open() {
    const r = await api.deps.check();
    platform = r.platform;
    load(r); finished = !r.missing.length; show(); draw();
    if (r.missing.length) install();
  }
  return { open };
}
