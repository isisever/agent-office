'use strict';
// The model a GUI chat session actually runs (not the stored picker value), read from claude's stream-json events.
// Pure, so it is testable: gui-proc.js feeds every message through it.

const MAX = 100;

/**
 * The model one stream-json message reports, or '' when it says nothing: the `system`/`init` event carries `model`,
 * a top-level assistant message carries `message.model` (never a sub-agent's, never the '<synthetic>' placeholder).
 * @param {any} msg @returns {string}
 */
function modelOfMessage(msg) {
  if (!msg || typeof msg !== 'object') return '';
  let m = '';
  if (msg.type === 'system' && msg.subtype === 'init') m = msg.model;
  else if (msg.type === 'assistant' && msg.parent_tool_use_id == null && msg.message && typeof msg.message === 'object') m = msg.message.model;
  if (typeof m !== 'string') return '';
  m = m.trim();
  return !m || m === '<synthetic>' ? '' : m.slice(0, MAX);
}

/**
 * What the readout shows right after a successful set_model, before claude's next message confirms it: the picked
 * model's resolved id from the reported list, else the value itself; '' (the default) keeps the current readout.
 * @param {string} value the model just set @param {{ value?: string, resolved?: string }[]} [models] @param {string} [current]
 * @returns {string}
 */
function modelAfterSet(value, models, current = '') {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return current;
  const hit = Array.isArray(models) ? models.find((m) => m && m.value === v) : null;
  return String(hit?.resolved || v).slice(0, MAX);
}

module.exports = { modelOfMessage, modelAfterSet };
