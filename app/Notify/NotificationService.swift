import Foundation
import UserNotifications

// Runs for each notification from a Mac before the phone shows it: opens the sealed box with this
// phone's key for that Mac and puts the real words in place of "Something needs you". A question
// gets its choices as buttons; each opens the app on that question with the choice picked, since
// an answer goes to the agent as the person's own words and needs Face ID there.
final class NotificationService: UNNotificationServiceExtension {
    private var handler: ((UNNotificationContent) -> Void)?
    private var shown: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        handler = contentHandler
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        shown = content
        let info = request.content.userInfo
        guard let mid = info["m"] as? String, let box = info["d"] as? String, let k = PushBox.key(for: mid),
              let note = try? PushBox.open(box, key: k.key, mid: mid, did: k.did) else {
            // No key for that Mac (forgotten here) or a box that doesn't open: the fixed words stand.
            return contentHandler(content)
        }
        content.title = note.title
        content.body = note.body
        content.threadIdentifier = "\(mid).\(note.thread ?? note.kind)"
        content.userInfo = Self.target(mid: mid, note: note)
        guard note.kind == "question", let options = note.options, !options.isEmpty else { return contentHandler(content) }
        let id = Self.category(options)
        content.categoryIdentifier = id
        let done = Done(handler: contentHandler, content: content)
        Task {
            await Self.register(id, options)
            done()
        }
    }

    // The system's handler and the content it gets, carried across to the task that registers the
    // buttons. Both are used once, after that task, and by nothing else.
    private struct Done: @unchecked Sendable {
        let handler: (UNNotificationContent) -> Void
        let content: UNNotificationContent
        func callAsFunction() { handler(content) }
    }

    // Out of time: show what's there, the fixed words at worst.
    override func serviceExtensionTimeWillExpire() {
        if let handler, let shown { handler(shown) }
    }

    // What the app reads when it's tapped (PhoneDelegate): never the box, only where to go.
    static func target(mid: String, note: PushNote) -> [String: Any] {
        var t: [String: Any] = ["m": mid, "kind": note.kind]
        if let q = note.q { t["q"] = q }
        if let thread = note.thread { t["thread"] = thread }
        if let options = note.options { t["options"] = options }
        return t
    }

    // One category per set of choices, so a question's buttons are its own.
    static func category(_ options: [String]) -> String {
        "dibs.q." + PushBox.b64u(Data(options.joined(separator: "\u{1F}").utf8)).prefix(48)
    }

    // The phone keeps the categories it's told; dibs's past questions' go once there are many.
    private static let keep = 20

    private static func register(_ id: String, _ options: [String]) async {
        let center = UNUserNotificationCenter.current()
        var all = await center.notificationCategories()
        guard !all.contains(where: { $0.identifier == id }) else { return }
        let mine = all.filter { $0.identifier.hasPrefix("dibs.q.") }
        if mine.count >= keep { all.subtract(Set(mine.prefix(mine.count - keep + 1))) }
        let actions = options.prefix(4).enumerated().map { i, o in
            UNNotificationAction(identifier: "opt.\(i)", title: o, options: [.foreground])
        }
        all.insert(UNNotificationCategory(identifier: id, actions: actions, intentIdentifiers: []))
        center.setNotificationCategories(all)
    }
}
