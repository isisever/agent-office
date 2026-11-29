// "One boss" (app contract v3.35), the side of the machine that runs a dispatched task: the app types the task as
// `[Agent Office: remote task #<id> from "<machine>"] <text>`; this module notes the id at prompt.submit and, on a
// main turn.complete with no worker of this session still running, writes <data dir>/reports/<id>.json (the answer,
// (the session's LAST non-empty answer, not every answer since the task started) redacted and cut to 40 KB (v3.48; the app cuts it further, with a marker, for an older dispatcher), PR links found in it, and the commits made since the task arrived). The app sends it to the dispatcher and
// deletes the file. A new marked task (another id) closes a still open one as partial; so does a wait of more than
// TASK_MAX_MS, measured from the task's start. A prompt the person types into the tab themselves (no marker), or the
// same task typed again, keeps the task open and followed (v3.89): it still reports at the next main turn end with no
// worker running, and no prompt restarts the TASK_MAX_MS clock. Such a report carries personPrompted: true: it may
// answer the person rather than the task, so the dispatcher never releases a waiting stage on it. A task never
// crosses into another conversation: a new session id (/clear, a new session) closes it as partial (`session`). Before typing, the app also writes <data dir>/tasks/<session>.json { id, at }
// (typedTaskId), so the task is known even if the engine hands the hook a prompt without the marker (a collapsed paste). On the dispatcher's side the boss gets only
// a fixed "report ready" row (readyText); the report itself is read through the office_reports tool.
import { clip, commitsSince, placeOfDir, redact } from './journal'
import type { Host, JournalCommit } from './journal'

export const REPORT_MAX = 40 * 1024 // v3.48 (cap report2); was 16 KB
export const REPORT_COMMITS = 30
const PR_RE = /https:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+|gitlab\.com\/[\w./-]+\/-\/merge_requests\/\d+)/g
export const REPORTS_DIR = 'reports'
export const TASKS_DIR = 'tasks'
export const TASK_MAX_MS = 2 * 3600 * 1000 // an open task is reported as partial this long after it started
const TYPED_FRESH_MS = 10 * 60 * 1000
const ID = /^[A-Za-z0-9_.:-]{1,64}$/
// the sender's name is quoted when typed; a task given as Claude Code's first-prompt argument loses its quotes (the
// app's promptArg drops `"` for Windows' cmd.exe, v3.83 amendment), so an unquoted name is a marker too
const MARKER = /^\[Agent Office: remote task #([A-Za-z0-9_.:-]{1,64}) from (?:"[^"\n]{0,64}"|[^"\]\n]{0,64})\] /

// answer: the last non-empty main-turn answer; personPrompted: the person typed into the session while the task was
// open; sid: the session the task was opened in ('' or absent: not known yet)
// parts: every assistant text of the task's turn(s), in order (the report joins them; absent on an older record: answer only)
export type PendingTask = { id: string; sinceMs: number; answer: string; personPrompted?: boolean; sid?: string; parts?: string[]; offset?: number }
export type TaskReport = { ok: boolean; partial: boolean; summary: string; commits: JournalCommit[]; at: number; truncated?: boolean; prs?: string[]; personPrompted?: boolean }

/** The task id of a prompt the app typed for a dispatched task, or undefined. */
export function taskIdOf(text: string): string | undefined {
  return MARKER.exec(typeof text === 'string' ? text : '')?.[1]
}

// v3.95 a dispatched task is worked with nobody at the tab: the session gets this as context with the task's prompt,
// never with a prompt the person types themselves
export const UNATTENDED_TASK_TEXT =
  'Nobody is at this tab: this task was dispatched by Agent Office. Do not use AskUserQuestion or plan mode for this task; decide, do the work, and state each assumption in the report.'

/** UNATTENDED_TASK_TEXT for a prompt that carries a dispatched task (the marker, or the id the app recorded before typing). */
export function taskContext(text: string, typedId?: string): string | undefined {
  return taskIdOf(text) || (typedId && ID.test(typedId)) ? UNATTENDED_TASK_TEXT : undefined
}

/** The open task of this session: one at a time; it reports once the main turn ends with no worker running. */
export class ReportTracker {
  pending: PendingTask | undefined = undefined

  /**
   * A prompt of the person or the app arrived (not an engine notification): a marked one (or one the app recorded as
   * typed, `typedId`) opens a task. → the previous task when it was still open under another id (the caller reports
   * it as partial, with its latest answer). The person's own prompt (no id) and the open task's own id keep the
   * task open, with its start time and its latest answer (v3.89); the person's own prompt marks it personPrompted.
   * `sid` is the session the prompt arrived in, remembered for `session`.
   */
  prompt(text: string, now: number, typedId?: string, sid?: string, offset?: number): PendingTask | undefined {
    const id = taskIdOf(text) ?? (typedId && ID.test(typedId) ? typedId : undefined)
    const before = this.pending
    if (!id) {
      if (before) before.personPrompted = true
      return undefined
    }
    if (before?.id === id) return undefined
    this.pending = { id, sinceMs: now, answer: '', ...(sid ? { sid } : {}), ...(typeof offset === 'number' && offset >= 0 ? { offset } : {}) }
    return before
  }

  /**
   * The session id is known (session.start). → the open task when it was opened in another session (/clear, a new
   * session in the same process): the caller reports it as partial, it is never carried into the new conversation.
   */
  session(sid: string): PendingTask | undefined {
    const task = this.pending
    if (!task || !sid) return undefined
    if (!task.sid) {
      task.sid = sid
      return undefined
    }
    if (task.sid === sid) return undefined
    this.pending = undefined
    return task
  }

  /** → the open task when it has waited longer than TASK_MAX_MS (report it as partial), else undefined. */
  expired(now: number): PendingTask | undefined {
    const task = this.pending
    if (!task || now - task.sinceMs <= TASK_MAX_MS) return undefined
    this.pending = undefined
    return task
  }

  /** The main turn ended with `running` workers of this session still at work. → the task to report now, if any. */
  complete(answer: string, running: number, turnTexts?: string[]): PendingTask | undefined {
    const task = this.pending
    if (!task) return undefined
    if (answer.trim()) task.answer = answer
    // turnTexts: every assistant text from the marked prompt on (it already holds earlier turns); else the answers seen so far
    if (turnTexts && turnTexts.some(t => t.trim())) task.parts = [...turnTexts.filter(t => t.trim()), ...(answer.trim() && turnTexts[turnTexts.length - 1]?.trim() !== answer.trim() ? [answer] : [])]   // the transcript may lag: the turn's own answer is always last
    else if (answer.trim() && task.parts?.[task.parts.length - 1] !== answer) task.parts = [...(task.parts ?? []), answer]
    if (running > 0) return undefined // its agents are still working: the turn after their notifications reports
    this.pending = undefined
    return task
  }
}

/**
 * How many background jobs of the session are still in flight: working agents plus background shells (Bash
 * run_in_background) that have not ended. A turn that ends while any is running is not the task's last turn.
 */
export function inFlightCount(workers: { doneAt?: number }[], shells: { endAt?: number }[]): number {
  return workers.filter(w => w.doneAt === undefined).length + shells.filter(s => s.endAt === undefined).length
}

const ASSISTANT_LINE = /"type"\s*:\s*"assistant"/
/** The most transcript bytes one turn end reads (the engine's own read limit is 4 MiB too). */
export const TRANSCRIPT_WINDOW = 4 * 1024 * 1024

/**
 * The transcript text after byte `offset` (where the task's prompt was recorded), at most TRANSCRIPT_WINDOW bytes: over
 * that, the tail window only (its first, cut line is dropped). Never throws; undefined when it cannot be read.
 */
export async function readTranscriptTail(host: Host, path: string, size: number, offset: number | undefined, isWindows = false): Promise<string | undefined> {
  try {
    const hasOffset = typeof offset === 'number' && offset >= 0 && offset <= size
    const from = hasOffset ? offset : 0
    if (size - from <= 0) return ''
    if (isWindows) return size > TRANSCRIPT_WINDOW ? undefined : await host.read(path)
    const want = Math.min(size - from, TRANSCRIPT_WINDOW)
    const r = await host.run(['tail', '-c', String(want), path], { timeoutMs: 5000 })
    if (r.exitCode !== 0) return undefined
    // the window starts at the task's offset or at the file's start: whole lines; otherwise its first line is cut
    const whole = want === size - from && (hasOffset || from === 0)
    return whole ? r.stdout : r.stdout.slice(r.stdout.indexOf('\n') + 1)
  } catch {
    return undefined
  }
}

/**
 * The assistant texts of the task's turn(s) in a transcript (JSONL): every text block of a main-chain assistant entry after
 * the prompt that opened task `id` (the marker, `remote task #<id>`); if that prompt is not found, after `sinceMs`.
 */
export function taskTexts(jsonl: string, id: string, sinceMs: number): string[] {
  const entries: { role: 'user' | 'assistant'; texts: string[]; prompt: string; at: number }[] = []
  const marked = `#${id}`
  for (const line of jsonl.split('\n')) {
    // only an assistant entry or the prompt that carries the task's marker matters: skip parsing every other line
    if (!ASSISTANT_LINE.test(line) && !(line.includes(marked) && line.includes('remote task'))) continue
    let o: any
    try { o = JSON.parse(line) } catch { continue }
    if (!o || o.isSidechain === true || (o.type !== 'user' && o.type !== 'assistant')) continue
    const c = o.message?.content
    const blocks: any[] = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []
    const texts = blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim()).map(b => b.text as string)
    const at = Date.parse(o.timestamp)
    entries.push({ role: o.type, texts, prompt: o.type === 'user' && !blocks.some(b => b?.type === 'tool_result') ? texts.join('\n') : '', at: Number.isFinite(at) ? at : 0 })
  }
  let from = -1
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].prompt && taskIdOf(entries[i].prompt) === id) { from = i; break }
  const out: string[] = []
  entries.forEach((e, i) => {
    if (e.role !== 'assistant' || !e.texts.length) return
    if (from >= 0 ? i > from : e.at >= sinceMs) out.push(...e.texts)
  })
  return out
}

const PART_KEEP = 100
const TRIM_MARK = (n: number) => `\n\n[... ${n} characters trimmed from the middle ...]\n\n`

/** Joins a turn's assistant texts in order within `max`: over it, the head and the tail are kept and the middle is trimmed. */
export function assembleSummary(parts: string[], max = REPORT_MAX): { text: string; trimmed: boolean } {
  const texts: string[] = []
  // bounded input: a text over `max` keeps its head and tail, and only the first and last PART_KEEP texts are joined
  for (const p of parts) {
    let t = p.trim()
    if (t.length > max) t = t.slice(0, Math.floor(max / 2)) + t.slice(t.length - Math.floor(max / 2))
    if (t && texts[texts.length - 1] !== t) texts.push(t)
  }
  if (texts.length > 2 * PART_KEEP) texts.splice(PART_KEEP, texts.length - 2 * PART_KEEP)
  const full = texts.join('\n\n')
  if (full.length <= max) return { text: full, trimmed: false }
  const room = Math.max(0, max - TRIM_MARK(full.length).length)
  const head = Math.floor(room * 0.4)
  const tail = room - head
  return { text: full.slice(0, head) + TRIM_MARK(full.length - head - tail) + full.slice(full.length - tail), trimmed: true }
}

/** The report of a task: the answer(s) redacted and cut, the commits, the time. */
export function reportOf(task: PendingTask, commits: JournalCommit[], now: number, partial = false): TaskReport {
  const assembled = task.parts?.length ? assembleSummary(task.parts.map(p => redact(p.trim()))) : undefined
  const full = assembled ? assembled.text : redact(task.answer.trim())
  const summary = (assembled ? full : clip(full, REPORT_MAX)) || '(the session gave no answer)'
  const prs = [...new Set(full.match(PR_RE) || [])].slice(0, 10)
  return { ok: true, partial, summary, commits: commits.slice(0, REPORT_COMMITS), at: now, ...(assembled?.trimmed || full.length > REPORT_MAX ? { truncated: true } : {}), ...(prs.length ? { prs } : {}), ...(task.personPrompted ? { personPrompted: true } : {}) }
}

/** Writes <root>/reports/<id>.json for the app (never throws). */
export async function writeReport(host: Host, root: string, cwd: string, task: PendingTask, now: number, partial = false, isWindows = false) {
  try {
    const place = cwd ? await placeOfDir(host, cwd) : { path: '' }
    const commits = 'top' in place && place.top ? (await commitsSince(host, place.top, task.sinceMs)).commits : []
    const dir = `${root}/${REPORTS_DIR}`
    await host.run(isWindows ? ['cmd.exe', '/d', '/c', 'if not exist "' + dir.replace(/\//g, '\\') + '" mkdir "' + dir.replace(/\//g, '\\') + '"'] : ['/bin/mkdir', '-p', '--', dir]).catch(() => undefined)
    await host.write(`${dir}/${task.id}.json`, JSON.stringify(reportOf(task, commits, now, partial)))
  } catch {
    // best effort: the dispatcher then sees the task as delivered without a report
  }
}

/** The task id the app recorded before typing into this session (<root>/tasks/<sid>.json), cleared once read. */
export async function typedTaskId(host: Host, root: string, sid: string, now: number): Promise<string | undefined> {
  if (!root || !ID.test(sid)) return undefined
  const file = `${root}/${TASKS_DIR}/${sid}.json`
  let raw = ''
  try {
    raw = await host.read(file)
  } catch {
    return undefined
  }
  if (!raw.trim()) return undefined
  await host.write(file, '').catch(() => undefined)
  try {
    const o = JSON.parse(raw) as { id?: unknown; at?: unknown }
    return typeof o.id === 'string' && ID.test(o.id) && typeof o.at === 'number' && Math.abs(now - o.at) <= TYPED_FRESH_MS ? o.id : undefined
  } catch {
    return undefined
  }
}

const cleanName = (value: unknown, max = 64) =>
  typeof value === 'string' ? clip(value.replace(/[\u0000-\u001f\u007f"`[\]]/g, ' ').replace(/\s+/g, ' ').trim(), max) : ''

/**
 * The prompt for an inbox row of kind 'report-ready' (the app writes { at, kind, id, machine, project }, never report
 * text; plus personPrompted: true when the person typed in that session while the task ran): a fixed notice, not a
 * task. undefined for any other row.
 */
export function readyText(row: unknown, wrap: (id: string, project: string, machine: string, personPrompted: boolean) => string): string | undefined {
  if (row === null || typeof row !== 'object') return undefined
  const r = row as Record<string, unknown>
  if (r.kind !== 'report-ready' || typeof r.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(r.id)) return undefined
  return wrap(r.id, cleanName(r.project) || '?', cleanName(r.machine) || '?', r.personPrompted === true)
}
