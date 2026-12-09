// Top-bar chip for a running iCloud backup or restore ("iCloud ↑ 40%" / "iCloud ↓ 3/10"). Hidden when no job is active;
// a click opens Settings → iCloud backup, where the per-project list is.
import { chipText, chipVisible } from './icloud-job-view.js';

/** @param {{ button: HTMLElement | null, t: (key: string, vars?: Record<string, any>) => string, api: any, open: () => void }} o */
export function mountIcloudChip({ button, t, api, open }) {
  if (!button || !api || !api.onJob) return null;
  const render = (job) => {
    const on = chipVisible(job);
    button.hidden = !on;
    if (!on) return;
    button.textContent = chipText(job, t);
    button.title = t('icloud.chipTitle');
  };
  button.addEventListener('click', open);
  api.onJob(render);
  api.job?.().then((r) => render(r?.job || null)).catch(() => {});
  return { render };
}
