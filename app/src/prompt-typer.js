'use strict';
// Types prompts into a terminal Claude Code, strictly one after the other. A prompt is a bracketed paste, then Enter
// delayMs later (once Claude Code has taken the paste). Two prompts sent inside that gap used to be pasted back to
// back, so both ended up in one input box and the first Enter submitted them as ONE message (the other prompt was
// merged or lost). Here the next paste starts only after the previous prompt's Enter, in the order given.

/**
 * @param {{ paste: (text: string) => void, enter: () => void, alive?: () => boolean, delayMs?: number,
 *           setTimer?: (fn: () => void, ms: number) => any }} o
 */
function createPromptTyper({ paste, enter, alive = () => true, delayMs = 300, setTimer = setTimeout }) {
  const queue = [];
  let typing = false;
  function next() {
    if (!queue.length) { typing = false; return; }
    if (!alive()) { queue.length = 0; typing = false; return; }
    typing = true;
    paste(queue.shift());
    setTimer(() => {
      if (alive()) enter();
      next();
    }, delayMs);
  }
  return {
    /** Queue a prompt; it is typed now when nothing is ahead of it. */
    type(text) { queue.push(String(text)); if (!typing) next(); },
    pending: () => queue.length + (typing ? 1 : 0),
  };
}

module.exports = { createPromptTyper };
