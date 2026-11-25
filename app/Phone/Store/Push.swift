import Foundation
import UIKit
import UserNotifications

// Notifications: when a question, a note, a handoff nobody took or an agent's hold on new jobs
// reaches the person, their Mac has the relay notify this phone (src/push.mjs, relay/src/push.js).
// What it says is sealed under a key this phone makes for each Mac and gives only to it, over the
// encrypted session; Apple and the relay carry a box they can't open, and the notification
// extension (Notify/) opens it here.
//
// Signing up with a Mac takes two steps. The APNs token and the key go to the Mac (POST /api/push,
// on this device's own record). The token also goes to the relay in each connection's hello, as a
// proven tab (Relay/PushToken.swift), which is how the relay knows that Mac may reach this phone.
enum Push {
    static var token: String? { PushToken.current }

    // Asks once for permission, then for a token; iOS hands it to PhoneDelegate.
    @MainActor
    static func start() async {
        let center = UNUserNotificationCenter.current()
        guard (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    // A new token from iOS. True when it changed, so each Mac has to hear it.
    static func got(_ deviceToken: Data) -> Bool {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard hex != token else { return false }
        UserDefaults.standard.set(hex, forKey: PushToken.defaultsKey)
        return true
    }

    // The sign-up a Mac should get, or nil when it already has this token and key today. A Mac
    // paired again gives this phone a new id there, and so a new key. Once a day it goes again
    // anyway: a Mac that was told the token is dead has forgotten it.
    static func signUp(mid: String, did: String) -> JS? {
        guard let token, let k = PushBox.keyMaking(for: mid, did: did) else { return nil }
        guard UserDefaults.standard.string(forKey: "push.\(mid)") != marker(token, did) else { return nil }
        return .object([("token", .string(token)), ("key", .string(PushBox.b64u(k.key)))])
    }

    static func signedUp(mid: String, did: String) {
        guard let token else { return }
        UserDefaults.standard.set(marker(token, did), forKey: "push.\(mid)")
    }

    private static func marker(_ token: String, _ did: String) -> String {
        "\(token) \(did) \(Int(Date().timeIntervalSince1970 / 86400))"
    }

    // A forgotten Mac's key goes, so its boxes no longer open here.
    static func forget(_ mid: String) {
        PushBox.forget(mid)
        UserDefaults.standard.removeObject(forKey: "push.\(mid)")
    }
}

// iOS's side of notifications: the token, and taps. iOS calls both delegates on the main thread.
@MainActor
final class PhoneDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    // Set once the app's store exists; a tap that comes first waits for it.
    var store: PhoneStore? {
        didSet { if let store, let early { store.open(early); self.early = nil } }
    }
    private var early: PushTarget?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard Push.got(deviceToken) else { return }
        Task { await store?.signUpForPush() }
    }

    // Shown while the app is open too: the person may be on another Mac's screen.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let target = PushTarget(response.notification.request.content.userInfo, action: response.actionIdentifier)
        MainActor.assumeIsolated {
            if let target { if let store { store.open(target) } else { early = target } }
        }
        completionHandler()
    }
}
