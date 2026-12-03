import SwiftUI

extension Color {
  init(hex: UInt32) {
    self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
  }
}

enum Space { static let xs: CGFloat = 4, s: CGFloat = 8, m: CGFloat = 12, l: CGFloat = 16, xl: CGFloat = 24 }
enum Radius { static let card: CGFloat = 12, bubble: CGFloat = 20, chip: CGFloat = 8, composer: CGFloat = 20 }

extension Color {
  /// A color that follows the system appearance (light or dark).
  static func adaptive(light: UInt32, dark: UInt32) -> Color {
    Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(Color(hex: dark)) : UIColor(Color(hex: light)) })
  }
}

/// Tokens mirror Studio's desktop palette (app/renderer/studio.css, --st-*): warm cream surfaces and a terracotta accent
/// in light, warm near-black in dark. Both follow the system appearance.
enum Theme {
  static let background = Color.adaptive(light: 0xF8F6F1, dark: 0x1F1E1B)   // --st-bg
  static let surface = Color.adaptive(light: 0xF1EEE7, dark: 0x191816)      // --st-side
  static let card = Color.adaptive(light: 0xFFFFFF, dark: 0x2A2925)         // --st-raised (cards, composer, tool chips)
  static let cardHi = Color.adaptive(light: 0xF1EEE7, dark: 0x34322D)
  static let userBubble = Color.adaptive(light: 0xEBE7DE, dark: 0x34322D)   // --st-bubble
  static let codeBg = Color.adaptive(light: 0xF0EDE6, dark: 0x262521)       // --st-code-bg
  static let text = Color.adaptive(light: 0x29261F, dark: 0xECE9E2)         // --st-text
  static let muted = Color.adaptive(light: 0x75716A, dark: 0xA8A399)        // --st-muted
  static let faint = Color.adaptive(light: 0xA19C93, dark: 0x7A766E)        // --st-faint
  static let stroke = Color(UIColor { $0.userInterfaceStyle == .dark
    ? UIColor(red: 236/255, green: 233/255, blue: 226/255, alpha: 0.10)
    : UIColor(red: 41/255, green: 38/255, blue: 31/255, alpha: 0.11) })     // --st-border
  static let accent = Color.adaptive(light: 0xC4673F, dark: 0xD9825C)       // --st-accent
  static let onAccent = Color.adaptive(light: 0xFFFFFF, dark: 0x1F1E1B)     // --st-on-accent
  /// Studio's assistant text is a serif; the system serif design stands in for the bundled Source Serif.
  static func assistantFont() -> Font { .system(size: 16.5, design: .serif) }
  static let working = Color.adaptive(light: 0x4F8A3C, dark: 0x8CC26A)
  static let approval = Color.adaptive(light: 0xB87A1E, dark: 0xE5A84D)
  static let idle = Color.adaptive(light: 0x8A8982, dark: 0x8A8982)
  static let danger = Color.adaptive(light: 0xC93B3F, dark: 0xE5484D)

  /// The desktop's group colors (--grp-* light / dark); nil for no color or an unknown id.
  static func groupColor(_ id: String) -> Color? {
    let table: [String: (UInt32, UInt32)] = [
      "red": (0xB3261E, 0xF28B82), "orange": (0xA64B12, 0xF2A066), "yellow": (0x856000, 0xE3BD4F), "green": (0x2F7A3A, 0x7CC487),
      "teal": (0x00756A, 0x5CC6B6), "blue": (0x2A5DB0, 0x86AEF0), "purple": (0x6B44B0, 0xB79CF0), "pink": (0xAD2F68, 0xF08CBA)]
    guard let c = table[id] else { return nil }
    return Color.adaptive(light: c.0, dark: c.1)
  }

  static func color(for status: String) -> Color {
    switch status {
    case "working": return working
    case "approval": return approval
    default: return idle
    }
  }
}

struct CardStyle: ViewModifier {
  var active = false   // the last opened session/project: the whole card is tinted and outlined in the accent colour
  func body(content: Content) -> some View {
    let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
    content
      .padding(14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background { ZStack { shape.fill(Theme.card); if active { shape.fill(Theme.accent.opacity(0.10)) } } }
      .overlay(shape.stroke(active ? Theme.accent.opacity(0.75) : Theme.stroke, lineWidth: active ? 1.5 : 1))
  }
}

extension View {
  func card(active: Bool = false) -> some View { modifier(CardStyle(active: active)) }
}

/// Colored dot plus label for a project or HQ status.
struct StatusPill: View {
  let status: String
  var body: some View {
    let c = Theme.color(for: status)
    HStack(spacing: 6) {
      Circle().fill(c).frame(width: 7, height: 7)
      Text(label).font(.caption.weight(.semibold)).foregroundColor(c).lineLimit(1).fixedSize(horizontal: true, vertical: false)
    }
    .padding(.horizontal, 10).padding(.vertical, 5)
    .background(c.opacity(0.14), in: Capsule())
  }
  private var label: LocalizedStringKey {
    switch status {
    case "working": return "Working"
    case "approval": return "Needs approval"
    default: return "Idle"
    }
  }
}

/// Online / offline indicator for the link to the desktop.
struct ConnectionBadge: View {
  let state: String
  var body: some View {
    HStack(spacing: 6) {
      Circle().fill(color).frame(width: 8, height: 8)
      Text(label).font(.caption.weight(.medium)).foregroundColor(.secondary).lineLimit(1).fixedSize(horizontal: true, vertical: false)
    }
    .fixedSize(horizontal: true, vertical: false)
  }
  private var color: Color {
    switch state {
    case "online": return Theme.working
    case "connecting", "pairing", "starting": return Theme.approval
    default: return Theme.danger
    }
  }
  private var label: LocalizedStringKey {
    switch state {
    case "online": return "Online"
    case "connecting", "starting": return "Connecting"
    case "pairing": return "Pairing"
    case "suspended": return "Paused"
    case "failed": return "Error"
    default: return "Offline"
    }
  }
}

func relativeTime(_ date: Date) -> String {
  // Within a few seconds of now, or ahead of it (clock skew between the Mac and the phone): "just now", never "in 0 sec."
  if date.timeIntervalSinceNow > -5 { return String(localized: "Just now") }
  let f = RelativeDateTimeFormatter()
  f.unitsStyle = .short
  f.locale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
  return f.localizedString(for: date, relativeTo: Date())
}
