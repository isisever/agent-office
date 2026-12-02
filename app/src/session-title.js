'use strict';
// CommonJS twin of session-title.mjs (the renderer imports the .mjs; main-side CJS files cannot require an ES module under
// tsc). test/session-title.test.mjs checks that both give the same answers.
// One place that turns a session's first prompt into the name shown in the window title, the toolbar, the sidebar rows,
// the closed-session list and the board's request cards. Claude Code and Agent Office wrap some prompts in machine tags
// (a large paste becomes <pasted_content id="..."> ... </pasted_content>, a remote order starts with an
// "[Agent Office: remote ...]" header); the person must never see those.

const PASTED_LABEL = 'Pasted text';

// Blocks that are never text the person wrote: dropped with their content.
const DROP_RE = /<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics|user-prompt-submit-hook)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi;
// Wrappers around text the person did write or pasted: only the tags go, the inner text stays.
const UNWRAP_RE = /<\/?(?:pasted_content|pasted-content|pasted_text|attachment|user_query)\b[^>]*>/gi;
// A machine header at the start: "[Agent Office: remote order from ...]" (also the older "Clawd Office" name).
const HEADER_RE = /^\s*\[(?:Agent|Clawd) Office\b[^\]]*(?:\]|$)/i;

/**
 * The text without machine wrappers or a leading machine header; line breaks stay. '' when nothing readable is left.
 * @param {unknown} text
 */
function stripPromptWrappers(text) {
  return String(text ?? '').replace(DROP_RE, ' ').replace(UNWRAP_RE, ' ').replace(HEADER_RE, ' ').trim();
}

/**
 * The readable name of a prompt on one line. A prompt that was only a wrapper and/or a machine header gives `fallback`
 * (default "Pasted text"); an empty prompt gives ''.
 * @param {unknown} text
 * @param {string} [fallback]
 */
function promptTitle(text, fallback = PASTED_LABEL) {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';
  return stripPromptWrappers(raw).replace(/\s+/g, ' ').trim() || fallback;
}

module.exports = { PASTED_LABEL, stripPromptWrappers, promptTitle };
