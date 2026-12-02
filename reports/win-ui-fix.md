# Windows UI fixes: session title wrapper and remote chat header

Branch: `fix/win-session-title-and-chat-header` (off main, no push, no release, no version bump).

## Bug 1: raw `<pasted_content id="...">` in session names
Root cause: `sessionInfo()` in `app/src/chat.js` took the first user text as `prompt`. The name shown everywhere is
`title || prompt`, and nothing stripped Claude Code's paste wrapper or Agent Office's `[Agent Office: remote ...]`
header. A remote machine running an older build sends the raw prompt, so the viewer must clean it too.

Fix: one helper, `app/src/session-title.mjs` (`promptTitle`, `stripPromptWrappers`, `PASTED_LABEL = "Pasted text"`).
It drops `system-reminder` / `ide_*` blocks, unwraps `pasted_content` tags (inner text kept), removes a leading
`[Agent Office: ...]` header (also an unclosed, cut one) and falls back to "Pasted text" when nothing readable is left.

Used by:
- `app/src/chat.js` `sessionInfo` (source of the sidebar rows, closed list and resume picker)
- `app/src/board-requests.js` `titleOf` (kanban request cards)
- `app/src/studio-ux.mjs` `sessionName` and `app/src/studio-view.mjs` `sessionNames` (sidebar names)
- `app/renderer/studio.js` (toolbar title, session row, closed row), so rows from a remote machine on an older build are cleaned too

The OS window title (`windowTitle` in `layout.mjs`) uses the project name, not the session, so it was never affected.
The "journal summary" was not found as a separate derivation.
Note: main-side CommonJS files use `app/src/session-title.js`, a twin of the `.mjs` (tsc rejects require of an ES module); a test checks both agree.

Test: `app/test/session-title.test.mjs` (wrapper, unclosed wrapper, header only, header plus text, system blocks, and
all four consumers).

## Bug 2: first chat line clipped against the remote header
Root cause (from the photo and `renderer/studio.css`): the inline remote view (`.rv-inline`) had a transparent header
row with 6px padding and no divider, directly above a `.chat-list` that has only 2px top padding. A line scrolling
past the list's top edge was cut mid-glyph right under the header, which reads as "under the header". Nothing is
macOS-only: no `-webkit` or titlebar inset is involved. The Windows build shows it because the header sits flush
below the scene strip with no inset to hide the clipped line.

Fix (`app/renderer/studio.css`, in both duplicated v3.158 blocks): header `flex: none`, opaque background,
`z-index: 2`, bottom padding 8px and a 1px bottom border; `.rv-body` `overflow: hidden`; `.chat-list` 8px top padding
and `scroll-padding-top`.

## Verified
- `node --test` on session-title, board-requests, chat, studio-ux, studio-view tests: 85 pass, 0 fail.
- ESLint (`npx -y eslint@9`) on all changed files: clean.
- `npx tsc -p app` and `npx tsc -p app/renderer` from the repo root: clean after switching to the CJS twin.

## Not verified
- The CSS fix was not seen on a real Windows build or in any browser; it is reasoned from the photo and the rules.
  Please look at a remote chat on Windows after installing a build.
- The studio.css duplicate block (v3.158 appears twice) was left as is, only both copies patched.
