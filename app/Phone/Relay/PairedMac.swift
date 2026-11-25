import CryptoKit
import Foundation
import LocalAuthentication

// A paired Mac as the phone keeps it: the pairing record, this device's Ed25519 key
// for that Mac, and the talk key's enclave blob (kept by Keychain.swift).
struct PairedMac: Codable, Sendable, Identifiable, Equatable {
    var record: PairRecord
    var deviceKey: Data
    // The talk key: an enclave blob on a phone, a raw P-256 key in the Simulator.
    var talkBlob: Data?
    var talkPub: Data?
    var talkSoftware: Data?
    // What the Mac calls itself on its board, once it's been read.
    var macName: String?

    var id: String { record.mid }
    var title: String { macName ?? "Mac \(record.fp.prefix(4))" }

    var device: DeviceKey {
        SoftwareDeviceKey(key: (try? Curve25519.Signing.PrivateKey(rawRepresentation: deviceKey)) ?? .init())
    }

    func talkKey(context: LAContextBox?) -> TalkKey? {
        if let talkSoftware, let k = try? P256.Signing.PrivateKey(rawRepresentation: talkSoftware) { return SoftwareTalkKey(key: k) }
        guard let talkBlob, let talkPub else { return nil }
        return EnclaveTalkKey(blob: talkBlob, publicKey: talkPub, context: context?.context)
    }
}

// LAContext isn't Sendable; this carries one to the signing task, which is the only user.
struct LAContextBox: @unchecked Sendable {
    let context: LAContext
}
