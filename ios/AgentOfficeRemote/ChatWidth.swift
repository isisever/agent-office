import SwiftUI

/// Pins the transcript column to the width the ScrollView offers.
///
/// A vertical ScrollView proposes its own width, but a child that reports a wider ideal width (a selectable `Text` with a very long
/// unbreakable token, a long URL or path) makes the LazyVStack grow past the screen. The parent then centres that oversized content,
/// which pushes the left `Space.l` inset off-screen: messages, tool chips and the typing dots end up at x = 0 while the composer
/// (outside the ScrollView) keeps its inset. It only happens for some messages, hence "sometimes". This layout never reports more
/// than the proposed width, so the horizontal padding applied outside it always stays visible.
enum ChatWidth {
  /// The width the column reports: the proposal when there is one, otherwise the child's own width.
  static func clamped(proposed: CGFloat?, child: CGFloat) -> CGFloat {
    guard let p = proposed, p.isFinite, p > 0 else { return child }
    return p
  }
}

struct ClampedWidth: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let v = subviews.first else { return .zero }
    let ideal = v.sizeThatFits(proposal)
    let w = ChatWidth.clamped(proposed: proposal.width, child: ideal.width)
    return CGSize(width: w, height: v.sizeThatFits(ProposedViewSize(width: w, height: proposal.height)).height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
  }
}
