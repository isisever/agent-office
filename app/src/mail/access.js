// Mail availability (pure): who gets the agent-office-mail server and which of its tools. Tested in test/mail-send.test.cjs.
'use strict';

/** With Full access the session gets these only: no inbox reading (untrusted mail next to full tool access). */
const RESTRICTED = ['mail_accounts', 'mail_draft', 'mail_drafts'];

/**
 * @param {{ hq?: boolean, engine: string, desk: boolean, memberIds?: string[], accounts: any[], full?: boolean }} o
 * @returns {{ ids: string[], restricted: boolean } | null} null: no mail server for this session
 */
function access(o) {
  if (o.hq || o.engine !== 'claude') return null;
  const ids = o.desk ? [...(o.memberIds || [])] : (o.accounts || []).filter((a) => a && a.sessions === true).map((a) => a.id);
  if (!ids.length) return null;
  return { ids, restricted: Boolean(o.full) };
}
const toolAllowed = (acc, tool) => Boolean(acc) && (!acc.restricted || RESTRICTED.includes(tool));

module.exports = { RESTRICTED, access, toolAllowed };
