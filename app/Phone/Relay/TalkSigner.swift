import CryptoKit
import Foundation
import LocalAuthentication

// Talking from a phone (docs/relay.md "Talking from a phone"). Answering, dismissing,
// telling and marking read reach agents as the person's own words, so the Mac wants
// more than the session for them: a phone paired from a --allow-talk link registers a
// P-256 key at pairing, kept in the Secure Enclave behind Face ID, and every talk call
// carries a fresh signature from it as the body's `uv`:
//
//   B   the body's fields but uv, sorted by name, written by hand as JSON.stringify would
//   D   SHA-256(tx("dibs-talk-v1", did, method, path, SHA-256(B), t as decimal))
//   sig ECDSA P-256 with SHA-256 over D (the signer hashes D again), raw r||s
//   uv  {t, kind: "raw", sig}, t in milliseconds since 1970
//
// The Mac refuses a t more than 2 minutes off its clock or not newer than the last one
// this phone used. This file is the whole of the talk protocol on the phone.
enum TalkSigner {
    // What seals the talking key in pair1 (as tk, under the pairing's name key).
    static let pairLabel = "dibs-pair-talk-v1"
    static let label = "dibs-talk-v1"

    // tk's plaintext, as the Mac reads it: {"kind":"raw","pub":"<x9.63 point, base64url>"}.
    static func pairPlain(_ pub: Data) -> JS {
        .object([("kind", .string("raw")), ("pub", .string(Wire.b64u(pub)))])
    }

    // B: names sorted, values strings or true/false, which is all a talk call sends.
    static func bodyBytes(_ body: [(String, JS)]) -> Data {
        JS.object(body.filter { $0.0 != "uv" }.sorted { $0.0 < $1.0 }).data
    }

    static func digest(did: String, method: String, path: String, body: [(String, JS)], t: Int64) -> Data {
        Wire.sha256(Wire.tx(label, did, method, path, Wire.sha256(bodyBytes(body)), String(t)))
    }

    // An answer's body: the person's words and the question as this phone showed it. Signed
    // together, the answer is bound to that question: the Mac refuses it (409) if the question
    // reads otherwise now, and the agent is shown the words the person saw (docs/relay.md "What a
    // signature proves"). The whole text goes, so the Mac and the phone never cut it differently.
    static func answer(_ text: String, asked: String) -> [(String, JS)] {
        [("text", .string(text)), ("asked", .string(asked))]
    }

    // The body to send: the call's own fields and uv beside them.
    static func signed(_ body: [(String, JS)], key: TalkKey, did: String, method: String, path: String,
                       t: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) throws -> JS {
        let sig = try key.sign(digest(did: did, method: method, path: path, body: body, t: t))
        return .object(body + [("uv", .object([("t", .int(t)), ("kind", .string("raw")), ("sig", .string(Wire.b64u(sig)))]))])
    }
}

protocol TalkKey: Sendable {
    // x9.63 uncompressed: 0x04, x, y.
    var publicKey: Data { get }
    // ECDSA with SHA-256 over the message, raw r||s.
    func sign(_ message: Data) throws -> Data
}

// The real one: made in the Secure Enclave, usable only after Face ID (or the passcode
// fallback the system offers), and only while the enrolled faces stay the same.
struct EnclaveTalkKey: TalkKey, @unchecked Sendable {
    // The key's blob: only this phone's Secure Enclave can use it.
    let blob: Data
    let publicKey: Data
    // One Face ID check covers the calls made with the same context (TalkAuth).
    var context: LAContext?

    static func make() throws -> EnclaveTalkKey {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                           [.privateKeyUsage, .biometryCurrentSet], &error) else {
            throw error!.takeRetainedValue() as Error
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        return EnclaveTalkKey(blob: key.dataRepresentation, publicKey: key.publicKey.x963Representation)
    }

    func sign(_ message: Data) throws -> Data {
        try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context).signature(for: message).rawRepresentation
    }
}

// Face ID once, then a few minutes of answers and messages without asking again.
@MainActor
enum TalkAuth {
    private static let reuse: TimeInterval = 300
    private static var current: (LAContext, Date)?

    static func context() -> LAContext {
        if let (c, at) = current, Date().timeIntervalSince(at) < reuse { return c }
        let c = LAContext()
        c.localizedReason = "Send this as you"
        current = (c, Date())
        return c
    }

    static func forget() {
        current?.0.invalidate()
        current = nil
    }
}

// The Simulator has no Secure Enclave, and tests need a key they can make: the same
// signatures from a key in memory. Never used on a phone that has an enclave.
struct SoftwareTalkKey: TalkKey {
    let key: P256.Signing.PrivateKey
    var publicKey: Data { key.publicKey.x963Representation }
    func sign(_ message: Data) throws -> Data { try key.signature(for: message).rawRepresentation }
}
