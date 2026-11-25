import CryptoKit
import Foundation

// One connection to the Mac through the relay: binary messages each way.
protocol Chan: Sendable {
    func send(_ data: Data) async
    func recv() async throws -> Data
    func close(_ why: String) async
}

// What went wrong, by the page's own codes (web/transport.js). The words the person
// reads are the app's, never the relay's: errors before a session exists are
// unauthenticated, so only these codes are believed.
struct RelayError: Error, Equatable, Sendable {
    enum Code: String, Sendable {
        case unpaired, pairExpired = "pair-expired", badPair = "bad-pair", badHello = "bad-hello", refused = "error"
        case impostor, tampered, malformed = "protocol", timeout, offline, closed, tooBig = "too-big", network
    }

    var code: Code
    var detail: String

    init(_ code: Code, _ detail: String = "") {
        self.code = code
        self.detail = detail
    }

    // The same failure, whatever the detail says.
    static func == (a: RelayError, b: RelayError) -> Bool { a.code == b.code }

    // A failed security check: something between the phone and the Mac changed what was sent.
    var isSecurity: Bool { code == .impostor || code == .tampered }
}

// The device's Ed25519 key: signs its half of pairing and every handshake.
protocol DeviceKey: Sendable {
    var publicKey: Data { get }
    func sign(_ data: Data) throws -> Data
}

struct SoftwareDeviceKey: DeviceKey {
    let key: Curve25519.Signing.PrivateKey
    var publicKey: Data { key.publicKey.rawRepresentation }
    func sign(_ data: Data) throws -> Data { try key.signature(for: data) }
}

// Where the protocol's random bytes come from, so tests can replay the page's.
struct Entropy: Sendable {
    var bytes: @Sendable (Int) -> Data

    static let system = Entropy { n in
        var d = Data(count: n)
        let ok = d.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, n, $0.baseAddress!) }
        precondition(ok == errSecSuccess, "the system's random source failed")
        return d
    }
}

// What the phone keeps about a paired Mac (the page's IndexedDB record).
struct PairRecord: Codable, Sendable, Equatable {
    var mid: String
    // The Mac's identity key, pinned at pairing, and its fingerprint from the link.
    var m: String
    var fp: String
    // The id the Mac gave this device.
    var did: String
    // The relay token: what admits this device's connections at the relay.
    var rt: String
    var name: String
    var paired: Double
}

enum Handshake {
    // Errors the Mac sends before a session exists: only these codes are believed.
    private static let believed: [String: RelayError.Code] = ["unpaired": .unpaired, "pair-expired": .pairExpired, "bad-pair": .badPair, "bad-hello": .badHello]

    static func hs(_ obj: JS) -> Data { Data([Wire.handshake]) + obj.data }

    static func readHs(_ b: Data) throws -> [String: Any] {
        guard b.first == Wire.handshake else { throw RelayError(.malformed, "expected a handshake message") }
        guard let m = try? JSONSerialization.jsonObject(with: b.dropFirst()) as? [String: Any] else {
            throw RelayError(.malformed, "malformed handshake message")
        }
        if m["t"] as? String == "err" { throw RelayError((m["code"] as? String).flatMap { believed[$0] } ?? .refused) }
        return m
    }

    private static func field(_ m: [String: Any], _ k: String, _ n: Int) -> Data? { (m[k] as? String).flatMap { Wire.unb64u($0, count: n) } }

    // pair1 and pair2 (docs/relay.md "Pairing"). talkPub: the phone's talking key, for a
    // link from --allow-talk; it goes sealed like the name, and the transcript covers it.
    static func pair(chan: Chan, link: PairLink, name: String, key: DeviceKey, talkPub: Data? = nil,
                     random: Entropy = .system, now: Double = Date().timeIntervalSince1970 * 1000) async throws -> PairRecord {
        let pid = Wire.hkdf(link.secret, info: "dibs-relay-v1 pair id", count: 16)
        let kp = SymmetricKey(data: Wire.hkdf(link.secret, info: "dibs-relay-v1 pair key"))
        let kn = SymmetricKey(data: Wire.hkdf(link.secret, info: "dibs-relay-v1 pair name"))
        // The name goes sealed and padded, with the relay token, so the relay learns neither.
        let rt = random.bytes(32)
        var plain = Data(name.utf8.prefix(Wire.namePad))
        plain.append(Data(count: Wire.namePad - plain.count))
        plain.append(rt)
        let iv = random.bytes(12)
        let sealed = try AES.GCM.seal(plain, using: kn, nonce: AES.GCM.Nonce(data: iv), authenticating: Data("dibs-pair-name-v1".utf8))
        let box = iv + sealed.ciphertext + sealed.tag
        let d = key.publicKey
        let nb = random.bytes(32)
        var tk: Data?
        if let talkPub {
            let tiv = random.bytes(12)
            let sealed = try AES.GCM.seal(TalkSigner.pairPlain(talkPub).data, using: kn, nonce: AES.GCM.Nonce(data: tiv),
                                          authenticating: Data(TalkSigner.pairLabel.utf8))
            tk = tiv + sealed.ciphertext + sealed.tag
        }
        let t1 = tk.map { Wire.tx("dibs-pair1-v1", link.mid, pid, d, nb, box, $0) } ?? Wire.tx("dibs-pair1-v1", link.mid, pid, d, nb, box)
        let s1 = try key.sign(t1)
        let mac1 = Data(HMAC<SHA256>.authenticationCode(for: t1 + s1, using: kp))
        let fields: [(String, JS)] = [("t", .string("pair1")), ("pid", .string(Wire.b64u(pid))), ("d", .string(Wire.b64u(d))),
                                      ("nb", .string(Wire.b64u(nb))), ("name", .string(Wire.b64u(box))),
                                      ("sig", .string(Wire.b64u(s1))), ("mac", .string(Wire.b64u(mac1)))]
        await chan.send(hs(.object(fields + (tk.map { [("tk", .string(Wire.b64u($0)))] } ?? []))))

        let m = try readHs(try await chan.recv())
        guard m["t"] as? String == "pair2", let M = field(m, "m", 32), let nm = field(m, "nm", 32), let s2 = field(m, "sig", 64),
              let mac2 = field(m, "mac", 32), let did = m["did"] as? String, Wire.unb64u(did, count: 16) != nil else {
            throw RelayError(.malformed, "malformed pairing answer")
        }
        // The key that answered must be the one the link named, or someone in between swapped it.
        guard Wire.fingerprint(M) == link.fp else { throw RelayError(.impostor, "the key that answered is not the Mac in the link") }
        let t2 = Wire.tx("dibs-pair2-v1", link.mid, pid, d, nb, box, M, nm, did)
        guard HMAC<SHA256>.isValidAuthenticationCode(mac2, authenticating: t2 + s2, using: kp) else {
            throw RelayError(.impostor, "the pairing answer failed its check")
        }
        guard let mk = try? Curve25519.Signing.PublicKey(rawRepresentation: M), mk.isValidSignature(s2, for: t2) else {
            throw RelayError(.impostor, "the Mac's signature failed")
        }
        return PairRecord(mid: link.mid, m: Wire.b64u(M), fp: link.fp, did: did, rt: Wire.b64u(rt), name: name, paired: now)
    }

    // The keys a session runs on, once both sides have signed the transcript.
    struct Keys: Sendable {
        var out: SymmetricKey
        var inn: SymmetricKey
        var sid: Data
    }

    static func keys(shared ss: Data, th: Data, sigM: Data, sigD: Data) -> Keys {
        let salt = Wire.sha256(Wire.tx("dibs-hs-keys-v1", th, sigM, sigD))
        return Keys(out: SymmetricKey(data: Wire.hkdf(ss, salt: salt, info: "dibs-relay-v1 key b2m")),
                    inn: SymmetricKey(data: Wire.hkdf(ss, salt: salt, info: "dibs-relay-v1 key m2b")),
                    sid: Wire.hkdf(ss, salt: salt, info: "dibs-relay-v1 sid"))
    }

    // hello1, hello2, hello3 (docs/relay.md "A session"). Returns once the Mac's first
    // frame, its 'ready', proves it derived the same keys.
    static func open(chan: Chan, record: PairRecord, key: DeviceKey, ephemeral: Curve25519.KeyAgreement.PrivateKey = .init(),
                     random: Entropy = .system) async throws -> Session {
        guard let M = Wire.unb64u(record.m, count: 32), Wire.fingerprint(M) == record.fp else {
            throw RelayError(.impostor, "the stored Mac key doesn't match its fingerprint")
        }
        let D = key.publicKey
        let eb = ephemeral.publicKey.rawRepresentation
        let nb = random.bytes(32)
        await chan.send(hs(.object([("t", .string("hello1")), ("did", .string(record.did)), ("eb", .string(Wire.b64u(eb))), ("nb", .string(Wire.b64u(nb)))])))

        let m = try readHs(try await chan.recv())
        guard m["t"] as? String == "hello2", let em = field(m, "em", 32), let nm = field(m, "nm", 32), let sigM = field(m, "sig", 64) else {
            throw RelayError(.malformed, "malformed handshake answer")
        }
        let th = Wire.tx("dibs-hs-v1", record.mid, record.did, D, eb, nb, M, em, nm)
        guard let mk = try? Curve25519.Signing.PublicKey(rawRepresentation: M), mk.isValidSignature(sigM, for: Wire.tx("dibs-hs2-v1", th)) else {
            throw RelayError(.impostor, "the Mac's handshake signature failed")
        }
        guard let peer = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: em),
              let secret = try? ephemeral.sharedSecretFromKeyAgreement(with: peer) else {
            throw RelayError(.impostor, "the Mac's ephemeral key is unusable")
        }
        let ss = secret.withUnsafeBytes { Data($0) }
        // A low-order point gives all zeros: an attempt to fix the secret.
        if ss.allSatisfy({ $0 == 0 }) { throw RelayError(.impostor, "the Mac's ephemeral key is unusable") }
        let sigD = try key.sign(Wire.tx("dibs-hs3-v1", th, sigM))
        await chan.send(hs(.object([("t", .string("hello3")), ("sig", .string(Wire.b64u(sigD)))])))

        let session = Session(chan: chan, keys: keys(shared: ss, th: th, sigM: sigM, sigD: sigD))
        try await session.confirm()
        return session
    }
}
