import SwiftUI

@main
struct AgentOfficeRemoteApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
  @StateObject private var link = WorkletModel()
  @Environment(\.scenePhase) private var scenePhase

  init() {
    // Bars use Studio's surface colors in both appearances.
    let nav = UINavigationBarAppearance(); nav.configureWithOpaqueBackground()
    nav.backgroundColor = UIColor(Theme.background); nav.shadowColor = UIColor(Theme.stroke)
    nav.titleTextAttributes = [.foregroundColor: UIColor(Theme.text)]
    nav.largeTitleTextAttributes = [.foregroundColor: UIColor(Theme.text)]
    UINavigationBar.appearance().standardAppearance = nav
    UINavigationBar.appearance().scrollEdgeAppearance = nav
    let tab = UITabBarAppearance(); tab.configureWithOpaqueBackground()
    tab.backgroundColor = UIColor(Theme.surface); tab.shadowColor = UIColor(Theme.stroke)
    UITabBar.appearance().standardAppearance = tab
    UITabBar.appearance().scrollEdgeAppearance = tab
  }

  var body: some Scene {
    WindowGroup {
      ContentView(link: link)
        .tint(Theme.accent)
        .onAppear { PushCoordinator.shared.link = link; link.start() }
        .onChange(of: link.hasPairing) { paired in if paired { PushCoordinator.shared.refresh() } }
    }
    .onChange(of: scenePhase) { phase in
      switch phase {
      case .background: link.suspend()   // the worklet tells the desktop "background" before the swarm suspends
      case .active: link.resume(); link.refreshOffice(); PushCoordinator.shared.refresh()
      default: break
      }
    }
  }
}
