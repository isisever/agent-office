'use strict';
// Applying a project's boss model to the sessions that already run (project settings -> Boss model).
// A chat (GUI) tab takes the new model with claude's set_model control request, no restart; a terminal tab restarts on
// its own session (the launch line carries `--model`); a tab that is mid-turn waits and gets it once it is idle.

/**
 * What to do with one running tab when the project's boss model changed.
 * @param {{ gui: boolean, busy: boolean, listed?: boolean }} s gui: a chat tab; busy: a turn runs, a request waits or
 *   an agent/shell works; listed: the chat's reported model list accepts the new value (a custom id may not be listed)
 * @returns {'set-model' | 'restart' | 'queue'}
 */
function liveModelPlan({ gui, busy, listed = true }) {
  if (busy) return 'queue';
  return gui && listed ? 'set-model' : 'restart';
}

/** The value a chat's set_model takes for a stored boss model: '' (set_model with no model) is Auto. */
const chatModelValue = (stored) => (typeof stored === 'string' ? stored : '');

module.exports = { liveModelPlan, chatModelValue };
