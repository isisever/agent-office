# rd-input

N-API addon (node-addon-api, MIT; node-gyp, MIT) for remote-desktop input injection: macOS CGEvent, Windows SendInput.
Own addon instead of robotjs/nut.js: tiny, no unicode-typing or DPI gaps, no third-party prebuilds to vet.

Build: `cd app/native/rd-input && npm install && npx node-gyp rebuild` (N-API v8, loads under Node and Electron).
- macOS: Xcode command line tools (`xcode-select --install`). Needs Accessibility permission at run time.
- Windows: Visual Studio 2022 Build Tools (workload "Desktop development with C++", Windows 10/11 SDK), Python 3.
  For per-arch packaging run node-gyp with `--arch=x64` / `--arch=arm64`. Input cannot reach elevated windows (UIPI).
Packaging: add `native/rd-input/build/Release/rd_input.node` to `files` and `asarUnpack` (wiring left to the host-side agent).
