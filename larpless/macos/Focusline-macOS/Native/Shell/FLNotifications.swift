import AppKit
import Foundation
import UserNotifications

/// Keeps banners visible while LarpLess is frontmost (`willPresent` → banner + sound). Kept alive as a singleton.
final class FLShellNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
  static let shared = FLShellNotificationDelegate()

  static func install() {
    let center = UNUserNotificationCenter.current()
    if center.delegate !== shared { center.delegate = shared }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    flShellLog("[FLNotifications] willPresent (foreground) → banner id=\(notification.request.identifier)")
    completionHandler([.banner, .sound, .list])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    let id = response.notification.request.identifier
    DispatchQueue.main.async {
      if id == FLUpdater.reminderNotificationId {
        // The update reminder opens Sparkle's update window instead of the main window.
        MainActor.assumeIsolated { FLUpdater.shared.showUpdate() }
        return
      }
      // Clicking a LarpLess alert brings the main window back.
      NSApp.activate(ignoringOtherApps: true)
      NSApp.windows.first { !($0 is NSPanel) && $0.canBecomeMain }?.makeKeyAndOrderFront(nil)
    }
    completionHandler()
  }
}

/// Bundled logo for notification banners (also used when the asset-catalog app icon is missing in dev builds).
enum FLNotificationAssets {
  static func attachLogo(to content: UNMutableNotificationContent) {
    guard let url = Bundle.main.url(forResource: "FLNotificationIcon", withExtension: "png") else {
      flShellLog("[FLNotifications] FLNotificationIcon.png missing from bundle")
      return
    }
    do {
      let attachment = try UNNotificationAttachment(
        identifier: "larpless-logo",
        url: url,
        options: [UNNotificationAttachmentOptionsTypeHintKey: "public.png"]
      )
      content.attachments = [attachment]
    } catch {
      flShellLog("[FLNotifications] logo attachment failed: \(error.localizedDescription)")
    }
  }
}

/// JS module `FLNotifications` (CONTRACTS.md §2).
@objc(FLNotifications)
final class FLNotifications: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  override init() {
    super.init()
    FLShellNotificationDelegate.install()
  }

  /// The current authorization without prompting: 'granted' (incl. provisional), 'denied' or 'notDetermined'.
  @objc func status(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      switch settings.authorizationStatus {
      case .notDetermined: resolve("notDetermined")
      case .denied: resolve("denied")
      default: resolve("granted")
      }
    }
  }

  /// System Settings → Notifications → LarpLess (once denied, requestAuthorization no longer prompts).
  @objc func openSettings(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    let id = Bundle.main.bundleIdentifier ?? ""
    let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)")
      ?? URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!
    DispatchQueue.main.async {
      if NSWorkspace.shared.open(url) {
        resolve(nil)
      } else {
        reject("E_INVALID_ARG", "Could not open System Settings for notifications", nil)
      }
    }
  }

  @objc func requestPermission(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    FLShellNotificationDelegate.install()
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, error in
      if let error { flShellLog("[FLNotifications] requestAuthorization error: \(error.localizedDescription)") }
      flShellLog("[FLNotifications] permission \(granted ? "granted" : "denied")")
      resolve(granted ? "granted" : "denied")
    }
  }

  @objc func post(_ n: NSDictionary, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let title = n["title"] as? String else {
      reject("E_INVALID_ARG", "post: title is required", nil)
      return
    }
    FLShellNotificationDelegate.install()
    let id = (n["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? UUID().uuidString
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = n["body"] as? String ?? ""
    if (n["sound"] as? NSNumber)?.boolValue ?? false { content.sound = .default }
    FLNotificationAssets.attachLogo(to: content)
    let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request) { error in
      if let error {
        // Resolve anyway: an alert that can't be shown (permission denied) must never break the session loop.
        flShellLog("[FLNotifications] post not delivered id=\(id): \(error.localizedDescription)")
        resolve(nil)
      } else {
        flShellLog("[FLNotifications] posted id=\(id)")
        resolve(nil)
      }
    }
  }
}
