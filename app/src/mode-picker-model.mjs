// Pure data for the permission-mode picker (renderer/mode-picker.js): colour tone per mode and the advanced group.
export const FULL_ACCESS = 'bypassPermissions';
/** @type {Record<string, 'danger' | 'ok' | 'neutral' | 'plan' | 'muted'>} */
export const MODE_TONE = { bypassPermissions: 'danger', auto: 'ok', acceptEdits: 'neutral', default: 'neutral', plan: 'plan', dontAsk: 'muted' };
/** Modes listed last under an "Advanced" separator. */
export const ADVANCED_MODES = ['dontAsk'];
