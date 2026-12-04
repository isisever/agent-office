import SwiftUI

extension View {
  /// Every chat row takes exactly the width the transcript offers and wraps inside it. `fixedSize(horizontal: false)` stops a long
  /// unbroken token (path, URL, code) from reporting its single-line ideal width, which would widen the scroll content and push
  /// every other row to the left. The horizontal padding comes from the transcript stack, never from individual rows.
  func chatRowWidth(_ alignment: Alignment = .leading) -> some View {
    self.fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: alignment)
  }
}
