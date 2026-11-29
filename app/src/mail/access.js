// Mail availability (pure): who gets the agent-office-mail server and which of its tools. Tested in test/mail-send.test.cjs.
'use strict';

/** Sessions without the desk guard get these only: no inbox reading (untrusted mail next to connectors, auto Bash or full tool access). */
const RESTRICTED = ['mail_accounts', 'mail_draft', 'mail_drafts'];

/**
 * @param {{ hq?: boolean, engine: string, desk: boolean, memberIds?: string[], accounts: any[], full?: boolean }} o
 * @returns {{ ids: string[], restricted: boolean } | null} null: no mail server for this session
 */
function access(o) {
  if (o.hq || o.engine !== 'claude') return null;
  if (o.desk && o.full) return null;   // a Full-access desk gets no mail server at all (the guard cannot hold next to skipped permissions)
  const ids = o.desk ? [...(o.memberIds || [])] : (o.accounts || []).filter((a) => a && a.sessions === true).map((a) => a.id);
  if (!ids.length) return null;
  return { ids, restricted: !o.desk };   // only a guarded desk may read the inbox
}
const toolAllowed = (acc, tool) => Boolean(acc) && (!acc.restricted || RESTRICTED.includes(tool));

module.exports = { RESTRICTED, access, toolAllowed };
