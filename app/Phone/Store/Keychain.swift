import Foundation
import Security

// Paired Macs (PairedMac): one Keychain item per Mac, readable only on this phone once
// it has been unlocked since boot, never backed up or synced.
enum Keychain {
    private static let service = "cc.dibs.phone.mac"

    static func all() -> [PairedMac] {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecMatchLimit as String: kSecMatchLimitAll, kSecReturnData as String: true]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [Data] else { return [] }
        return items.compactMap { try? JSONDecoder().decode(PairedMac.self, from: $0) }.sorted { $0.record.paired < $1.record.paired }
    }

    @discardableResult
    static func save(_ mac: PairedMac) -> Bool {
        guard let data = try? JSONEncoder().encode(mac) else { return false }
        let key: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                  kSecAttrAccount as String: mac.record.mid]
        let attrs: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(key as CFDictionary, attrs as CFDictionary) == errSecSuccess { return true }
        return SecItemAdd(key.merging(attrs) { a, _ in a } as CFDictionary, nil) == errSecSuccess
    }

    static func remove(_ mid: String) {
        let key: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                  kSecAttrAccount as String: mid]
        SecItemDelete(key as CFDictionary)
    }
}
