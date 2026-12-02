# Hidden sidebar reopen handle

## Workaround (before the fix, builds up to 1.1.39)
No keyboard shortcut, menu item or command palette entry reopened the sidebar. The Görünüm (View) menu only had:
Ofisi gizle/göster (Ctrl+Alt+O), Yeniden yükle, Geliştirici araçları, Tam ekran.
Studio mode: the only way back was the small chevron. If it is not visible, open DevTools
(Görünüm > Geliştirici araçları) and run `localStorage.setItem('studioSidebarCollapsed','0')`, then
Görünüm > Yeniden yükle. Classic layout: the toolbar's ≡ button always worked.

## Fix (this branch)
- Studio: ONE toggle (sidebar icon) is now the first item of the top toolbar (#studio-header, next to
  the session name / project / branch / account chips). It never moves and is outside the collapsing
  sidebar. The old chevron inside the sidebar / prepended to #titlebar is gone.
- New menu item Görünüm > "Kenar çubuğunu göster/gizle" (EN: View > "Show / hide sidebar"),
  shortcut Ctrl+Shift+B (Windows/Linux) / Cmd+Shift+B (macOS); works in Studio and the classic layout.
  Not used elsewhere (Ctrl+B is left to the terminal; Ctrl+Shift is only copy/paste letters C/V/X).
- Tooltip (TR+EN) shows the shortcut: "Kenar çubuğunu göster/gizle (Ctrl+Shift+B)".
- Persistence: the toolbar button is always rendered when Studio is on, so a persisted collapsed state
  cannot trap the user after restart; the menu shortcut is a second way out.

## Root cause
When collapsed, the toggle was re-parented into #titlebar (a drag region) and styled with a
cross-state position hack (absolute inside the sidebar when open, static flex item when closed).
That placement depended on titlebar layout and drag-region hit testing, which differs on Windows
(native frame, no 84px traffic-light gap, `.platform-win32 #titlebar` overrides), and there was no
other entry point. Exact Windows-only trigger could not be reproduced on macOS (unverified).
Design decision: a single permanent toolbar control plus a menu/shortcut fallback.

## Files
app/renderer/studio.js, studio.css, studio-icons.js, app.js, dev-mock.js; app/main.js (View menu);
app/preload.js (sidebar:toggle); app/locales/en.json, tr.json; app/test/studio-sidebar-collapse.test.mjs.

## Verification
eslint (npx -y eslint@9 .), tsc -p app, tsc -p app/renderer clean; node --test test/studio-*.test.*: 135 pass, 0 fail.

## Unverified
Not run on real Windows or visually in the Electron app: icon rendering/alignment in the toolbar,
that Ctrl+Shift+B is not swallowed by a Windows IME/keyboard layout, and the actual Windows cause.
