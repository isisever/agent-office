// Native input injection. macOS: CGEvent. Windows: SendInput. Coordinates are global pixels
// (macOS: points in the global display space; Windows: virtual-desktop pixels).
#include <napi.h>
#include <string>
#include <vector>
#ifdef __APPLE__
#include <ApplicationServices/ApplicationServices.h>
#elif defined(_WIN32)
#include <windows.h>
#endif

// trusted(prompt) -> bool. Always true on Windows (no grant needed).
static Napi::Value Trusted(const Napi::CallbackInfo& i) {
  Napi::Env env = i.Env();
#ifdef __APPLE__
  bool prompt = i.Length() > 0 && i[0].IsBoolean() && i[0].As<Napi::Boolean>().Value();
  const void* keys[] = {kAXTrustedCheckOptionPrompt};
  const void* vals[] = {prompt ? kCFBooleanTrue : kCFBooleanFalse};
  CFDictionaryRef opts = CFDictionaryCreate(NULL, keys, vals, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  bool ok = AXIsProcessTrustedWithOptions(opts);
  CFRelease(opts);
  return Napi::Boolean::New(env, ok);
#else
  return Napi::Boolean::New(env, true);
#endif
}

#ifdef __APPLE__
static CGEventFlags g_flags = (CGEventFlags)0;
static void Post(CGEventRef e) { if (!e) return; CGEventSetFlags(e, g_flags); CGEventPost(kCGHIDEventTap, e); CFRelease(e); }
#endif

#ifdef _WIN32
// Sends n INPUT records. Returns 0 on success, else the Win32 error (or 1 when none is set). NOTE: UIPI (an elevated or
// higher-integrity foreground window) does NOT show up here: SendInput still reports success and the event is dropped
// silently. Use foregroundElevated() to detect that case. JS treats undefined (older builds) as success.
static Napi::Value Send(const Napi::CallbackInfo& i, INPUT* in, UINT n) {
  SetLastError(0);
  UINT sent = SendInput(n, in, sizeof(INPUT));
  if (sent == n) return Napi::Number::New(i.Env(), 0);
  DWORD err = GetLastError();
  return Napi::Number::New(i.Env(), err ? err : 1);
}
#endif

// move(x, y, dragButton): dragButton -1 none, 0 left, 1 middle, 2 right (DOM numbering).
static Napi::Value Move(const Napi::CallbackInfo& i) {
  double x = i[0].As<Napi::Number>().DoubleValue(), y = i[1].As<Napi::Number>().DoubleValue();
  int drag = i.Length() > 2 ? i[2].As<Napi::Number>().Int32Value() : -1;
#ifdef __APPLE__
  CGPoint p = CGPointMake(x, y);
  CGEventType t = drag == 0 ? kCGEventLeftMouseDragged : drag == 2 ? kCGEventRightMouseDragged : drag == 1 ? kCGEventOtherMouseDragged : kCGEventMouseMoved;
  CGMouseButton b = drag == 2 ? kCGMouseButtonRight : drag == 1 ? kCGMouseButtonCenter : kCGMouseButtonLeft;
  Post(CGEventCreateMouseEvent(NULL, t, p, b));
#elif defined(_WIN32)
  int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  if (vw < 2 || vh < 2) return Napi::Number::New(i.Env(), 0);
  INPUT in = {}; in.type = INPUT_MOUSE;
  in.mi.dx = (LONG)(((x - vx) * 65535.0) / (vw - 1)); in.mi.dy = (LONG)(((y - vy) * 65535.0) / (vh - 1));
  in.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
  return Send(i, &in, 1);
#endif
  (void)drag; (void)x; (void)y;
  return i.Env().Undefined();
}

// button(b, down, x, y, clickCount): b is the DOM button number (0 left, 1 middle, 2 right, 3 back, 4 forward).
static Napi::Value Button(const Napi::CallbackInfo& i) {
  int b = i[0].As<Napi::Number>().Int32Value(); bool down = i[1].As<Napi::Boolean>().Value();
  double x = i[2].As<Napi::Number>().DoubleValue(), y = i[3].As<Napi::Number>().DoubleValue();
  int clicks = i.Length() > 4 ? i[4].As<Napi::Number>().Int32Value() : 1;
#ifdef __APPLE__
  CGEventType t = b == 0 ? (down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp) : b == 2 ? (down ? kCGEventRightMouseDown : kCGEventRightMouseUp) : (down ? kCGEventOtherMouseDown : kCGEventOtherMouseUp);
  CGMouseButton mb = b == 0 ? kCGMouseButtonLeft : b == 2 ? kCGMouseButtonRight : (CGMouseButton)(b == 1 ? 2 : b);
  CGEventRef e = CGEventCreateMouseEvent(NULL, t, CGPointMake(x, y), mb);
  if (e) CGEventSetIntegerValueField(e, kCGMouseEventClickState, clicks < 1 ? 1 : clicks);
  Post(e);
#elif defined(_WIN32)
  INPUT in = {}; in.type = INPUT_MOUSE;
  switch (b) {
    case 0: in.mi.dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP; break;
    case 1: in.mi.dwFlags = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP; break;
    case 2: in.mi.dwFlags = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP; break;
    default: in.mi.dwFlags = down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP; in.mi.mouseData = b == 3 ? XBUTTON1 : XBUTTON2;
  }
  return Send(i, &in, 1);
#endif
  (void)b; (void)down; (void)x; (void)y; (void)clicks;
  return i.Env().Undefined();
}

// wheel(dx, dy): positive dy scrolls content up (DOM deltaY sign is flipped by the JS layer). Units are lines.
static Napi::Value Wheel(const Napi::CallbackInfo& i) {
  int dx = i[0].As<Napi::Number>().Int32Value(), dy = i[1].As<Napi::Number>().Int32Value();
#ifdef __APPLE__
  Post(CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitLine, 2, dy, dx, 0));
#elif defined(_WIN32)
  Napi::Value r = Napi::Number::New(i.Env(), 0);
  if (dy) { INPUT in = {}; in.type = INPUT_MOUSE; in.mi.dwFlags = MOUSEEVENTF_WHEEL; in.mi.mouseData = (DWORD)(dy * WHEEL_DELTA); r = Send(i, &in, 1); }
  if (dx) { INPUT in = {}; in.type = INPUT_MOUSE; in.mi.dwFlags = MOUSEEVENTF_HWHEEL; in.mi.mouseData = (DWORD)(dx * WHEEL_DELTA); Napi::Value r2 = Send(i, &in, 1); if (r2.As<Napi::Number>().Int32Value() != 0) r = r2; }
  return r;
#endif
  (void)dx; (void)dy;
  return i.Env().Undefined();
}

// setFlags(mask): macOS modifier state for subsequent events (1 shift, 2 ctrl, 4 alt, 8 meta). No-op on Windows.
static Napi::Value SetFlags(const Napi::CallbackInfo& i) {
#ifdef __APPLE__
  int m = i[0].As<Napi::Number>().Int32Value(); CGEventFlags f = (CGEventFlags)0;
  if (m & 1) f = (CGEventFlags)(f | kCGEventFlagMaskShift);
  if (m & 2) f = (CGEventFlags)(f | kCGEventFlagMaskControl);
  if (m & 4) f = (CGEventFlags)(f | kCGEventFlagMaskAlternate);
  if (m & 8) f = (CGEventFlags)(f | kCGEventFlagMaskCommand);
  g_flags = f;
#endif
  (void)i;
  return i.Env().Undefined();
}

// key(code, down, extended): macOS kVK code / Windows virtual-key code (scancode derived via MapVirtualKey).
static Napi::Value Key(const Napi::CallbackInfo& i) {
  int code = i[0].As<Napi::Number>().Int32Value(); bool down = i[1].As<Napi::Boolean>().Value();
  bool ext = i.Length() > 2 && i[2].As<Napi::Boolean>().Value();
#ifdef __APPLE__
  Post(CGEventCreateKeyboardEvent(NULL, (CGKeyCode)code, down));
#elif defined(_WIN32)
  INPUT in = {}; in.type = INPUT_KEYBOARD;
  in.ki.wVk = (WORD)code; in.ki.wScan = (WORD)MapVirtualKeyW(code, MAPVK_VK_TO_VSC);
  in.ki.dwFlags = (down ? 0 : KEYEVENTF_KEYUP) | (ext ? KEYEVENTF_EXTENDEDKEY : 0);
  return Send(i, &in, 1);
#endif
  (void)code; (void)down; (void)ext;
  return i.Env().Undefined();
}

// text(str): types unicode text regardless of keyboard layout.
static Napi::Value Text(const Napi::CallbackInfo& i) {
  std::u16string s = i[0].As<Napi::String>().Utf16Value();
#ifdef __APPLE__
  for (size_t off = 0; off < s.size(); off += 16) {
    UniCharCount n = (UniCharCount)std::min<size_t>(16, s.size() - off);
    for (int down = 1; down >= 0; down--) {
      CGEventRef e = CGEventCreateKeyboardEvent(NULL, 0, down);
      if (!e) continue;
      CGEventKeyboardSetUnicodeString(e, n, (const UniChar*)s.data() + off);
      CGEventPost(kCGHIDEventTap, e); CFRelease(e);
    }
  }
#elif defined(_WIN32)
  std::vector<INPUT> v;
  for (char16_t c : s) {
    INPUT a = {}; a.type = INPUT_KEYBOARD; a.ki.wScan = (WORD)c; a.ki.dwFlags = KEYEVENTF_UNICODE; v.push_back(a);
    a.ki.dwFlags |= KEYEVENTF_KEYUP; v.push_back(a);
  }
  if (!v.empty()) return Send(i, v.data(), (UINT)v.size());
#endif
  (void)s;
  return i.Env().Undefined();
}

// foregroundElevated(): Windows only. true when the foreground window's process has a higher integrity level than ours
// (or cannot be opened/read because access is denied), i.e. Windows (UIPI) drops our SendInput to it. false otherwise.
static Napi::Value ForegroundElevated(const Napi::CallbackInfo& i) {
  bool r = false;
#ifdef _WIN32
  // Integrity RID of a process token, or -1 when it cannot be read; *denied is set on ERROR_ACCESS_DENIED.
  auto integrity = [](HANDLE proc, bool* denied) -> long {
    HANDLE tok = NULL; long rid = -1;
    if (!OpenProcessToken(proc, TOKEN_QUERY, &tok)) { if (GetLastError() == ERROR_ACCESS_DENIED) *denied = true; return -1; }
    DWORD len = 0; GetTokenInformation(tok, TokenIntegrityLevel, NULL, 0, &len);
    if (len) {
      std::vector<BYTE> buf(len);
      if (GetTokenInformation(tok, TokenIntegrityLevel, buf.data(), len, &len)) {
        PSID sid = ((TOKEN_MANDATORY_LABEL*)buf.data())->Label.Sid;
        rid = (long)*GetSidSubAuthority(sid, (DWORD)(*GetSidSubAuthorityCount(sid) - 1));
      }
    }
    CloseHandle(tok);
    return rid;
  };
  HWND w = GetForegroundWindow(); DWORD pid = 0;
  if (w) GetWindowThreadProcessId(w, &pid);
  if (pid) {
    bool denied = false;
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!h) r = GetLastError() == ERROR_ACCESS_DENIED;   // cannot even open it: a higher integrity process
    else {
      long fg = integrity(h, &denied), mine = integrity(GetCurrentProcess(), &denied);
      r = denied || (fg >= 0 && mine >= 0 && fg > mine);
      CloseHandle(h);
    }
  }
#endif
  return Napi::Boolean::New(i.Env(), r);
}

static Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("trusted", Napi::Function::New(env, Trusted));
  exports.Set("move", Napi::Function::New(env, Move));
  exports.Set("button", Napi::Function::New(env, Button));
  exports.Set("wheel", Napi::Function::New(env, Wheel));
  exports.Set("setFlags", Napi::Function::New(env, SetFlags));
  exports.Set("key", Napi::Function::New(env, Key));
  exports.Set("text", Napi::Function::New(env, Text));
  exports.Set("foregroundElevated", Napi::Function::New(env, ForegroundElevated));
  return exports;
}
NODE_API_MODULE(rd_input, Init)
