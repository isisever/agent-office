'use strict';
// One place that turns a session's first prompt into the name shown in the window, the toolbar, the sidebar rows, the
// closed-session list and the board's cards. Claude Code and Agent Office wrap some prompts in machine tags (a large
// paste becomes <pasted_content id="..."> ... </pasted_content>, a remote order starts with an
// "[Agent Office: remote ...]" header); the person must never see those. The wording of the label shown for a prompt
// that was only such a wrapper is the display layer's (locales: studio.pastedText), never stored.
// THIS FILE is the CommonJS twin of session-title.mjs (tsc rejects require of an ES module); test/session-title.test.mjs checks both agree.

// Blocks that are never text the person wrote: dropped with their content (an unclosed one up to the end).
const DROP_RE = /<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics|user-prompt-submit-hook)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi;
// Wrappers around text the person did write or pasted: only the tags go, the inner text stays.
const UNWRAP_RE = /<\/?(?:pasted_content|pasted-content|pasted_text|attachment|user_query)\b[^>]*>/gi;
const HEADER_START_RE = /^\s*\[(?:Agent|Clawd) Office\b/i;

/** Removes a leading "[Agent Office: ...]" header: its own line only, brackets balanced (a device name may contain ]). */
function dropHeader(/** @type {string} */ text) {
  if (!HEADER_START_RE.test(text)) return text;
  const start = text.indexOf('[');
  const eol = text.indexOf('\n', start);
  const end = eol < 0 ? text.length : eol;
  let depth = 0;
  for (let i = start; i < end; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return text.slice(i + 1);
  }
  return text.slice(end);   // never closed (a cut title): the whole line goes, never the next one
}

/**
 * The text without machine wrappers or a leading machine header; line breaks stay. '' when nothing readable is left.
 * @param {unknown} text
 */
function stripPromptWrappers(text) {
  return dropHeader(String(text ?? '').replace(DROP_RE, ' ').replace(UNWRAP_RE, ' ')).trim();
}

/** The readable name of a prompt on one line; '' when it was empty or only a wrapper / machine header. @param {unknown} text */
function promptTitle(text) {
  return stripPromptWrappers(text).replace(/\s+/g, ' ').trim();
}

/** True when a prompt has text but nothing the person wrote (only a wrapper and/or a machine header). @param {unknown} text */
function wrapperOnly(text) {
  return Boolean(String(text ?? '').trim()) && !promptTitle(text);
}

/** What the person is shown: the readable name, else `label` for a wrapper-only prompt, else ''. @param {unknown} text @param {string} label */
function displayTitle(text, label) {
  return promptTitle(text) || (wrapperOnly(text) ? label : '');
}

/** What is stored: the readable name, or the raw text for a wrapper-only prompt (so the session still lists; display labels it). @param {unknown} text */
function storedTitle(text) {
  return promptTitle(text) || String(text ?? '').replace(/\s+/g, ' ').trim();
}

module.exports = { stripPromptWrappers, promptTitle, wrapperOnly, displayTitle, storedTitle };
