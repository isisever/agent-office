import SwiftUI
import UserNotifications

/// Phone push: asks for notification permission once after pairing, registers with APNs and hands the token to the
/// worklet (which forwards it to the desktop). The phone never talks to the push relay.
@MainActor
final class PushCoordinator {
  static let shared = PushCoordinator()
  weak var link: WorkletModel?
  private let askedKey = "pushPermissionAsked"
  private let offKey = "pushOffSent"

  /// Called when the app becomes active and when pairing completes.
  func refresh() {
    guard let link, link.hasPairing else { return }
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { settings in
      Task { @MainActor in
        let d = UserDefaults.standard
        switch settings.authorizationStatus {
        case .notDetermined:
          guard !d.bool(forKey: self.askedKey) else { return }
          d.set(true, forKey: self.askedKey)
          let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
          if granted { UIApplication.shared.registerForRemoteNotifications() } else { self.pushOff() }
        case .authorized, .provisional, .ephemeral:
          d.set(false, forKey: self.offKey)
          UIApplication.shared.registerForRemoteNotifications()   // the token can change: register on every launch
        case .denied:
          self.pushOff()
        @unknown default: break
        }
      }
    }
  }

  private func pushOff() {
    let d = UserDefaults.standard
    guard !d.bool(forKey: offKey) else { return }
    d.set(true, forKey: offKey)
    link?.sendPushOff()
  }

  func didRegister(_ token: Data) {
    link?.sendPushToken(token.map { String(format: "%02x", $0) }.joined())
  }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    Task { @MainActor in PushCoordinator.shared.didRegister(deviceToken) }
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

  /// Foreground: the app already shows the state, so no banner and no sound.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([])
  }

  /// A tap opens the project named by the payload's projectId.
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    let id = response.notification.request.content.userInfo["projectId"] as? String
    Task { @MainActor in if let id, !id.isEmpty { PushCoordinator.shared.link?.openProjectId = id } }
    completionHandler()
  }
}
