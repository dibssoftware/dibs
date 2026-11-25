import Foundation

// This phone's APNs token, which the relay hears in every connection's hello (as a proven tab,
// so only a Mac this phone is paired with can have it notified). Store/Push.swift keeps it.
enum PushToken {
    static let defaultsKey = "apns"

    // In hex, once iOS has given one.
    static var current: String? { UserDefaults.standard.string(forKey: defaultsKey) }

    // Debug builds run against Apple's sandbox; TestFlight and the App Store, production.
    static var sandbox: Bool {
        #if DEBUG
        true
        #else
        false
        #endif
    }

    // What the relay hears first on a paired device's connection.
    static func hello(rt: String, token: String? = current) -> JS {
        var o: [(String, JS)] = [("t", .string("hello")), ("rt", .string(rt))]
        if let token {
            o.append(("apns", .string(token)))
            if sandbox { o.append(("sb", .bool(true))) }
        }
        return .object(o)
    }
}
