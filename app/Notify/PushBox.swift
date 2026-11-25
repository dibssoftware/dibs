import CryptoKit
import Foundation
import Security

// What a notification from a Mac says, sealed by that Mac (src/push.mjs sealPush) under a key this
// phone made and gave only to it. Apple carries the box beside a fixed "Something needs you"; the
// notification extension opens it here and shows these words instead. Shared by the app (which
// makes and keeps the keys), the extension (which opens boxes) and the tests.
struct PushNote: Decodable, Equatable, Sendable {
    // question, needs, note, handoff, halt, or many (several at once).
    var kind: String
    var title: String
    var body: String
    // Where tapping it goes: a question by id, or an agent's thread by name.
    var q: String?
    var thread: String?
    // A question's choices, shown as the notification's buttons.
    var options: [String]?
}

// Where a tapped notification goes. pick: the choice whose button was tapped.
struct PushTarget: Equatable, Sendable {
    var mid: String
    var question: String?
    var thread: String?
    var pick: String?

    init?(_ info: [AnyHashable: Any], action: String) {
        guard let mid = info["m"] as? String else { return nil }
        self.mid = mid
        question = info["q"] as? String
        thread = info["thread"] as? String
        if action.hasPrefix("opt."), let i = Int(action.dropFirst(4)), let options = info["options"] as? [String], options.indices.contains(i) {
            pick = options[i]
        }
    }
}

enum PushBox {
    // The App Group the app and its notification extension share, keychain items included.
    static let group = "group.cc.dibs.phone"
    private static let service = "cc.dibs.phone.push"

    // iv (12) || ciphertext || tag (16), base64url; the associated data names the Mac and this
    // phone's id there, so a box opens only as from that Mac, for this phone.
    static func open(_ box: String, key: Data, mid: String, did: String) throws -> PushNote {
        guard let b = unb64u(box), b.count > 28, key.count == 32 else { throw CryptoKitError.incorrectParameterSize }
        let sealed = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: b.prefix(12)), ciphertext: b.dropFirst(12).dropLast(16), tag: b.suffix(16))
        let plain = try AES.GCM.open(sealed, using: SymmetricKey(data: key), authenticating: Data("dibs-push-v1 \(mid) \(did)".utf8))
        return try JSONDecoder().decode(PushNote.self, from: plain)
    }

    // The key and device id this phone uses with one Mac.
    struct Key: Codable, Equatable {
        var key: Data
        var did: String
    }

    // Readable by the extension once the phone has been unlocked since it started, never synced.
    static func key(for mid: String) -> Key? {
        var q = query(mid)
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return try? JSONDecoder().decode(Key.self, from: d)
    }

    // This phone's key for a Mac, made the first time it's asked for.
    static func keyMaking(for mid: String, did: String) -> Key? {
        if let k = key(for: mid), k.did == did { return k }
        let k = Key(key: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }, did: did)
        guard let data = try? JSONEncoder().encode(k) else { return nil }
        SecItemDelete(query(mid) as CFDictionary)
        let add = query(mid).merging([kSecValueData as String: data,
                                      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { a, _ in a }
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess ? k : nil
    }

    static func forget(_ mid: String) {
        SecItemDelete(query(mid) as CFDictionary)
    }

    private static func query(_ mid: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: mid,
         kSecAttrAccessGroup as String: group]
    }

    static func b64u(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func unb64u(_ s: String) -> Data? {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        t += String(repeating: "=", count: (4 - t.utf8.count % 4) % 4)
        return Data(base64Encoded: t)
    }
}
