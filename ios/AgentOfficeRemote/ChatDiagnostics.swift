import SwiftUI

/// Lightweight diagnostic for the intermittent "chat rows start at x = 0" layout report. It measures where the transcript sits and
/// writes ONE line (at most once a minute) when an assistant row's leading inset drops below `minInset`.
/// The line goes through `WorkletModel.diag`: os_log (subsystem of the app) plus the in-app Settings diagnostics list.
struct ChatFrame: Equatable {
  var minX: CGFloat = .nan
  var width: CGFloat = .nan
}

private struct ScrollFrameKey: PreferenceKey {
  static var defaultValue = ChatFrame()
  static func reduce(value: inout ChatFrame, nextValue: () -> ChatFrame) { value = nextValue() }
}
private struct StackFrameKey: PreferenceKey {
  static var defaultValue = ChatFrame()
  static func reduce(value: inout ChatFrame, nextValue: () -> ChatFrame) { value = nextValue() }
}
/// The smallest leading edge among the assistant rows that are currently realized (LazyVStack keeps only visible ones).
private struct RowMinXKey: PreferenceKey {
  static var defaultValue: CGFloat = .infinity
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = min(value, nextValue()) }
}

private func frameReader<K: PreferenceKey>(_ key: K.Type) -> some View where K.Value == ChatFrame {
  GeometryReader { g in
    let f = g.frame(in: .global)
    Color.clear.preference(key: key, value: ChatFrame(minX: f.minX.rounded(), width: f.width.rounded()))
  }
}

extension View {
  func chatScrollFrame() -> some View { background(frameReader(ScrollFrameKey.self)) }
  func chatStackFrame() -> some View { background(frameReader(StackFrameKey.self)) }
  func chatAssistantRowFrame() -> some View {
    background(GeometryReader { g in Color.clear.preference(key: RowMinXKey.self, value: g.frame(in: .global).minX.rounded()) })
  }
  /// Collects the three measurements; calls `report` (already rate limited) when the row inset is below `minInset`.
  func chatLayoutProbe(minInset: CGFloat = CGFloat(UserDefaults.standard.object(forKey: "uiProbeInset") as? Double ?? 8), report: @escaping (_ scroll: ChatFrame, _ stack: ChatFrame, _ rowMinX: CGFloat) -> String?) -> some View {
    modifier(ChatLayoutProbe(minInset: minInset, report: report))
  }
}

private struct ChatLayoutProbe: ViewModifier {
  let minInset: CGFloat
  let report: (ChatFrame, ChatFrame, CGFloat) -> String?
  @State private var scroll = ChatFrame()
  @State private var stack = ChatFrame()
  @State private var row: CGFloat = .infinity
  @State private var lastLogged = Date.distantPast
  @State private var pending: Task<Void, Never>?

  private var inset: CGFloat { row - (scroll.minX.isFinite ? scroll.minX : 0) }

  /// Re-checks the inset after any of the three measurements changed; logs once a minute at most, after a one second settle.
  private func evaluate() {
    pending?.cancel()
    guard row.isFinite, inset < minInset else { return }
    // Settle first: pushes and rotations pass through transient frames. Log only if the bad inset is still there a second later.
    pending = Task { @MainActor in
      try? await Task.sleep(nanoseconds: 1_000_000_000)
      guard !Task.isCancelled, row.isFinite, inset < minInset, Date().timeIntervalSince(lastLogged) >= 60 else { return }
      lastLogged = Date()
      _ = report(scroll, stack, row)
    }
  }

  func body(content: Content) -> some View {
    content
      .onPreferenceChange(ScrollFrameKey.self) { scroll = $0; evaluate() }
      .onPreferenceChange(StackFrameKey.self) { stack = $0; evaluate() }
      .onPreferenceChange(RowMinXKey.self) { new in
        guard new.isFinite else { return }   // no assistant row realized right now: keep the last measurement
        row = new
        evaluate()
      }
  }
}
