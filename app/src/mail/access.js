// Mail availability (pure): who gets the agent-office-mail server and which of its tools. Tested in test/mail-send.test.cjs.
'use strict';

/** Sessions without the desk guard get these only: no inbox reading (untrusted mail next to connectors, auto Bash or full tool access). */
const RESTRICTED = ['mail_accounts', 'mail_draft', 'mail_drafts'];
/** Per-account opt-ins for restricted sessions: reading needs `sessionsRead`, replying needs `sessionsReply` (which needs `sessionsRead`). */
const READ_TOOLS = ['mail_list', 'mail_read', 'mail_folders'];
const REPLY_TOOL = 'mail_reply';
/** A desk never sends through a tool: its drafts wait for the person's click. */
const DESK_DENIED = [REPLY_TOOL];

const canRead = (a) => a?.sessions === true && a.sessionsRead === true;
const canReply = (a) => canRead(a) && a.sessionsReply === true;

/**
 * @param {{ hq?: boolean, engine: string, desk: boolean, memberIds?: string[], accounts: any[], full?: boolean }} o
 * @returns {{ ids: string[], restricted: boolean, readIds?: string[], replyIds?: string[] } | null} null: no mail server for this session
 */
function access(o) {
  if (o.hq || o.engine !== 'claude') return null;
  if (o.desk && o.full) return null;   // a Full-access desk gets no mail server at all (the guard cannot hold next to skipped permissions)
  const ids = o.desk ? [...(o.memberIds || [])] : (o.accounts || []).filter((a) => a && a.sessions === true).map((a) => a.id);
  if (!ids.length) return null;
  if (o.desk) return { ids, restricted: false };
  // an ordinary session reads / replies only on accounts whose owner switched that on
  const list = o.accounts || [];
  return { ids, restricted: true, readIds: list.filter((a) => ids.includes(a.id) && canRead(a)).map((a) => a.id), replyIds: list.filter((a) => ids.includes(a.id) && canReply(a)).map((a) => a.id) };
}
const toolAllowed = (acc, tool) => {
  if (!acc) return false;
  if (!acc.restricted) return !DESK_DENIED.includes(tool);
  if (RESTRICTED.includes(tool)) return true;
  if (READ_TOOLS.includes(tool)) return (acc.readIds || []).length > 0;
  if (tool === REPLY_TOOL) return (acc.replyIds || []).length > 0;
  return false;
};
/** The account ids a tool may use in this session (a restricted session: only the opted-in ones). */
const idsForTool = (acc, tool) => {
  if (!acc) return [];
  if (!acc.restricted) return acc.ids;
  if (READ_TOOLS.includes(tool)) return acc.readIds || [];
  if (tool === REPLY_TOOL) return acc.replyIds || [];
  return acc.ids;
};

module.exports = { RESTRICTED, READ_TOOLS, REPLY_TOOL, access, toolAllowed, idsForTool };
