// Generated from plugin/hooks/auto-approve.ts by app/scripts/sync-core.mjs (contract v3.108): do not edit.
// Auto-approve (contract v3.71): which permission requests Agent Office may answer "allow" for the person when the
// project's switch is on. Pure and dependency-free. The list of refusals is short on purpose: it is not a sandbox,
// only a net under the clearly destructive commands, and when in doubt the dialog goes to the person as before.

// A question to the person, not a permission: answering it for them would pick an option or approve a plan unseen.
const QUESTION_TOOLS = ['AskUserQuestion', 'ExitPlanMode']

// Whole-command shapes that a split into segments would hide: a fork bomb, and a download piped or fed into a shell.
const FORK_BOMB = /:\s*\(\s*\)\s*\{/
const PIPE_TO_SHELL = /\b(?:curl|wget)\b[^;&\n]*\|\s*(?:sudo\s+)?(?:\S*\/)?(?:ba|z|da|k|fi)?sh\b/
const SHELL_FROM_DOWNLOAD = /\b(?:ba|z|da|k|fi)?sh\b[^;&|\n]*<\(\s*(?:curl|wget)\b/
// a shell or `eval` fed a download through command substitution: `sh -c "$(curl …)"`, `eval "$(wget -qO- …)"`, backticks too
const SHELL_FROM_SUBSTITUTION = /\b(?:(?:ba|z|da|k|fi)?sh|eval)\b[^;&|\n]*(?:\$\(|`)\s*(?:curl|wget)\b/

// `;`, `&&`, `||`, `|`, `&`, newlines, and where a subshell or command substitution starts or ends (not `{`: `${HOME}`)
const SEGMENT_BREAK = /\|\||&&|[;|&\n]|\$\(|[`()]/

// Words that only run the command after them (with their options): the next word is still a command
const WRAPPERS = ['{', 'env', 'exec', 'command', 'builtin', 'nohup', 'time', 'nice', 'xargs', 'sh', 'bash', 'zsh', '-c']
const POWER_COMMANDS = ['shutdown', 'reboot', 'halt', 'poweroff']
const DISK_VERBS = /^(?:erase|secureerase|zerodisk|randomdisk|partitiondisk|reformat)/i

/** The word without quotes, a leading backslash (`\rm`) and its folder (`/bin/rm`). */
const bare = (word        )         => word.replace(/['"]/g, '').replace(/^\\/, '')
const nameOf = (word        )         => bare(word).replace(/^.*\//, '')

/** `-r`, `-Rf`, `--recursive`: a short flag cluster holding one of `letters`, or one of the long flags. */
const hasFlag = (words          , letters        , long          )          =>
  words.some(w => (w.startsWith('--') ? long.some(l => w === l || w.startsWith(`${l}=`)) : w.startsWith('-') && [...letters].some(c => w.includes(c))))

/** `/`, `~`, `$HOME`, `.`, `..` or a bare `*`, with or without a trailing `/` or `/*`: everything, or everything here. */
function isBroadTarget(word        )          {
  const target = bare(word).replace(/\/\*?$/, '')
  return ['', '~', '$HOME', '${HOME}', '.', '..', '*'].includes(target)
}

function isDestructiveSegment(segment        )          {
  const words = segment.trim().split(/\s+/).filter(Boolean).map(bare)
  const names = words.map(nameOf)
  // anywhere in the segment, `echo "sudo"` too: the person decides what runs as root
  if (names.some(n => n === 'sudo' || n === 'doas')) return true
  if (names.some(n => n.startsWith('mkfs'))) return true

  // the power commands only where a command stands: `git commit -m "fix reboot"` is not one
  const first = words.findIndex((w, i) => !(/^\w+=/.test(w) || WRAPPERS.includes(names[i] ?? '') || w.startsWith('-')))
  if (POWER_COMMANDS.includes(names[first] ?? '')) return true

  for (const [i, name] of names.entries()) {
    const rest = words.slice(i + 1)
    const flags = rest.filter(w => w.startsWith('-'))
    const targets = rest.filter(w => !w.startsWith('-'))
    if (name === 'rm' && hasFlag(flags, 'rR', ['--recursive']) && targets.some(isBroadTarget)) return true
    if ((name === 'chmod' || name === 'chown') && hasFlag(flags, 'R', ['--recursive']) && targets.some(isBroadTarget)) return true
    if (name === 'dd' && rest.some(w => w.startsWith('of='))) return true
    if (name === 'diskutil' && rest.some(w => DISK_VERBS.test(w))) return true
    if (name === 'git') {
      if (rest.includes('push') && (hasFlag(flags, 'f', ['--force', '--force-with-lease', '--force-if-includes']) || targets.some(w => w.startsWith('+')))) return true
      if (rest.includes('reset') && rest.includes('--hard')) return true
      if (rest.includes('clean') && hasFlag(flags, 'f', ['--force'])) return true
    }
  }
  return false
}

/** Whether a shell command is one of the clearly destructive ones the person must still approve. */
export function isDestructiveCommand(command        )          {
  // a backslash at the end of a line continues the command: `rm \<newline> -rf /` is one `rm -rf /`
  const joined = command.replace(/\\\r?\n/g, ' ')
  if (FORK_BOMB.test(joined) || PIPE_TO_SHELL.test(joined) || SHELL_FROM_DOWNLOAD.test(joined) || SHELL_FROM_SUBSTITUTION.test(joined)) return true
  return joined.split(SEGMENT_BREAK).some(isDestructiveSegment)
}

// File tools: a write there outlives the session or raises its own permissions (Claude's settings, hooks, shell startup)
const FILE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const PROTECTED_SEGMENTS = ['.claude', '.git', '.ssh']
const PROTECTED_FILES = ['.claude.json', '.mcp.json', '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.bash_login', '.profile', '.envrc']

/** Whether a file tool's path is one the person must approve: pure string check, `/` and `\\` separators alike. */
export function isProtectedPath(path        )          {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.some(p => PROTECTED_SEGMENTS.includes(p)) || PROTECTED_FILES.includes(parts[parts.length - 1] ?? '')
}

/**
 * Whether Agent Office may answer this permission request with "allow". False for a question to the person, for a
 * Bash call whose command cannot be read, for a destructive command (any tool that carries a `command`), and for a
 * file tool writing to a protected path (Claude's own settings, git hooks, shell startup files, `.ssh`) or without one.
 */
export function canAutoApprove(toolName         , toolInput         )          {
  if (typeof toolName !== 'string' || !toolName || QUESTION_TOOLS.includes(toolName)) return false
  if (FILE_TOOLS.includes(toolName)) {
    const input = toolInput && typeof toolInput === 'object' ? (toolInput                                                    ) : {}
    const path = typeof input.file_path === 'string' ? input.file_path : input.notebook_path
    if (typeof path !== 'string' || !path.trim() || isProtectedPath(path)) return false
  }
  const command = toolInput && typeof toolInput === 'object' ? (toolInput                         ).command : undefined
  if (typeof command === 'string') return command.trim() !== '' && !isDestructiveCommand(command)
  return toolName !== 'Bash'
}

const DETAIL_MAX = 200

/** The path a file-like tool call targets (Edit, Write, Read, NotebookEdit ...), or '' when it has none. */
function pathOf(toolInput         )         {
  const input = toolInput && typeof toolInput === 'object' ? (toolInput                                                    ) : {}
  const path = typeof input.file_path === 'string' ? input.file_path : input.notebook_path
  return typeof path === 'string' ? path.trim() : ''
}

/**
 * What a permission dialog is about, short enough for a phone: a Bash command (capped at 200 characters) or the file
 * path of a file tool. Empty when the input says nothing readable. The app redacts secrets before it goes on a wire.
 * `protectedPath` is true when the request targets a protected path (the same list `canAutoApprove` refuses).
 */
export function permissionDetail(toolName         , toolInput         )                                             {
  const path = pathOf(toolInput)
  const command = toolInput && typeof toolInput === 'object' ? (toolInput                         ).command : undefined
  const raw = typeof command === 'string' ? command : path
  const detail = raw.replace(/\s+/g, ' ').trim().slice(0, DETAIL_MAX)
  return { detail, protectedPath: path !== '' && isProtectedPath(path) }
}

const ASK_QUESTIONS_MAX = 4
const ASK_OPTIONS_MAX = 8
const ASK_QUESTION_CHARS = 200
const ASK_HEADER_CHARS = 40
const ASK_LABEL_CHARS = 80
const squash = (v         , max        ) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/**
 * The questions of an AskUserQuestion dialog for the phone: question text, header and option labels only (no
 * descriptions, previews or other input), whitespace collapsed and every size capped. Empty for any other tool or an
 * input that is not readable. The app redacts secrets before it goes on a wire.
 */
export function questionsOf(toolName         , toolInput         )                                                                                               {
  if (toolName !== 'AskUserQuestion' || !toolInput || typeof toolInput !== 'object') return []
  const list = (toolInput                           ).questions
  if (!Array.isArray(list)) return []
  const out                                                                                               = []
  for (const q of list.slice(0, ASK_QUESTIONS_MAX)) {
    if (!q || typeof q !== 'object') continue
    const r = q                                                                                      
    const question = squash(r.question, ASK_QUESTION_CHARS)
    const options = (Array.isArray(r.options) ? r.options.slice(0, ASK_OPTIONS_MAX) : [])
      .map(o => ({ label: squash((o                              )?.label, ASK_LABEL_CHARS) }))
    if (!question || options.length === 0 || options.some(o => !o.label)) return []   // an unreadable question: nothing is offered, the Mac answers
    const header = squash(r.header, ASK_HEADER_CHARS)
    out.push({ question, ...(header ? { header } : {}), ...(r.multiSelect === true ? { multiSelect: true } : {}), options })
  }
  return out
}
