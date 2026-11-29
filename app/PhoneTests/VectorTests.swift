import CryptoKit
import Foundation
import Testing

// The phone's port of the relay protocol against bytes the page (web/transport.js) and
// the Mac (src/relay.mjs) made for each other: make-vectors.mjs ran them together with
// the page's randomness fixed. Given the same randomness, the phone has to send exactly
// what the page sent, and accept exactly what the Mac answered.

final class Token {}

struct Vectors: Decodable {
    struct Tx: Decodable { var label: String; var fields: [String]; var kinds: [String]; var hex: String }
    struct B64: Decodable { var s: String; var hex: String? }
    struct Norm: Decodable { var s: String; var norm: String }
    struct Json: Decodable { var json: String; var padded: String }
    struct Link: Decodable {
        var url, plain, code, box, mid, secret, fp, ticket, pid, kp, kn: String
        var bad: [String]
    }
    struct Pair: Decodable {
        var name, deviceSeed, devicePub, rt, nameIv, nb, tkIv, talkPub, t1: String
        var pair1: [String: String]
        var pair2: [String: String]
        var record: [String: String]
    }
    struct Frame: Decodable { var to: String; var hex: String }
    struct Session: Decodable {
        var ephSeed, nb, th, hs3, salt, kB2M, kM2B, sid: String
        var hello1, hello2, hello3: [String: String]
        var frames: [Frame]
    }
    struct Talk: Decodable {
        struct Res: Decodable { var status: Int }
        var did, method, path, bytes, tx, digest, sig: String
        var t: Int64
        var accepted, replayed: Res
    }

    var tx: Tx
    var b64u: [B64]
    var normCode: [Norm]
    var json: [Json]
    var link: Link
    var pair: Pair
    var session: Session
    var talk: Talk

    static func load() throws -> Vectors {
        let url = try #require(Bundle(for: Token.self).url(forResource: "vectors", withExtension: "json"))
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    }
}

private func hex(_ s: String) -> Data {
    var out = Data()
    var i = s.startIndex
    while i < s.endIndex {
        let j = s.index(i, offsetBy: 2)
        out.append(UInt8(s[i ..< j], radix: 16)!)
        i = j
    }
    return out
}

private func toHex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

private func hsMessage(_ obj: [String: String]) -> Data {
    Data([Wire.handshake]) + (try! JSONSerialization.data(withJSONObject: obj))
}

private func sentJSON(_ d: Data) -> [String: String] {
    #expect(d.first == Wire.handshake)
    return (try? JSONSerialization.jsonObject(with: d.dropFirst()) as? [String: String]) ?? [:]
}

// The page's randomness, handed out in the order the protocol asks for it.
private func entropy(_ parts: [Data]) -> Entropy {
    let queue = Queue(parts)
    return Entropy { n in queue.next(n) }
}

private final class Queue: @unchecked Sendable {
    private var parts: [Data]
    private let lock = NSLock()
    init(_ parts: [Data]) { self.parts = parts }
    func next(_ n: Int) -> Data {
        lock.withLock {
            let d = parts.removeFirst()
            precondition(d.count == n, "asked for \(n) random bytes, the page used \(d.count) here")
            return d
        }
    }
}

// The relay, played from the recording: the Mac's messages arrive in order, each one
// after the phone has sent what came before it.
private actor Scripted: Chan {
    private var script: [(toMac: Bool, data: Data)]
    private(set) var sent: [Data] = []
    private var inbox: [Data] = []
    private var waiters: [CheckedContinuation<Data, Error>] = []
    private(set) var closed: String?

    init(_ script: [(Bool, Data)]) {
        self.script = script.map { (toMac: $0.0, data: $0.1) }
        Task { await self.release() }
    }

    private func release() {
        while let next = script.first, !next.toMac {
            script.removeFirst()
            if waiters.isEmpty { inbox.append(next.data) } else { waiters.removeFirst().resume(returning: next.data) }
        }
    }

    func send(_ data: Data) async {
        sent.append(data)
        if script.first?.toMac == true { script.removeFirst() }
        release()
    }

    func recv() async throws -> Data {
        release()
        if !inbox.isEmpty { return inbox.removeFirst() }
        if closed != nil { throw RelayError(.closed) }
        return try await withCheckedThrowingContinuation { waiters.append($0) }
    }

    func close(_ why: String) async {
        closed = why
        for w in waiters { w.resume(throwing: RelayError(.closed, why)) }
        waiters.removeAll()
    }
}

// Ed25519 from CryptoKit is randomized, so the phone's own signatures never match the
// page's. The handshake's keys hang on the device's signature, so for the session the
// device signs with the page's signature, after checking it was asked to sign the same bytes.
private struct PageSigner: DeviceKey {
    let publicKey: Data
    let expect: Data
    let signature: Data
    func sign(_ data: Data) throws -> Data {
        #expect(toHex(data) == toHex(expect), "the phone signed a different hello3 transcript than the page")
        return signature
    }
}

@Suite("Relay protocol, against the page's bytes")
struct VectorTests {
    let v: Vectors

    init() throws { v = try Vectors.load() }

    @Test func transcriptEncoding() {
        let fields: [any TxField] = zip(v.tx.fields, v.tx.kinds).map { f, kind -> any TxField in kind == "h" ? hex(f) : f }
        #expect(toHex(Wire.tx(v.tx.label, fields)) == v.tx.hex)
    }

    @Test func base64urlIsStrict() {
        for c in v.b64u {
            #expect(Wire.unb64u(c.s).map(toHex) == c.hex, "\(c.s)")
        }
    }

    @Test func typedCodesNormalize() {
        for c in v.normCode {
            #expect(TypedCode.normalize(c.s) == c.norm, "\(c.s)")
        }
    }

    @Test func jsonMatchesJSONStringify() {
        let req = JS.object([("t", .string("req")), ("id", .int(1)), ("method", .string("GET")), ("path", .string("/api/board")), ("body", .null)])
        let tell = JS.object([("to", .string("web-app")), ("text", .string("Ship it \"now\", then \\ check /tmp\nok\ttab\u{01}\u{7f}\u{2028} \u{e9} \u{65e5}\u{672c} \u{1D11E}"))])
        let mixed = JS.object([("a", .bool(true)), ("b", .bool(false)), ("n", .int(0)), ("m", .int(-12)), ("big", .int(1_764_000_000_000)),
                               ("arr", .array([.int(1), .string("x"), .null])), ("o", .object([]))])
        for (value, want) in zip([req, tell, mixed], v.json) {
            #expect(value.text == want.json)
            #expect(Wire.pad(value.data).map(toHex) == want.padded)
        }
    }

    @Test func pairingLinkAndCode() async throws {
        let link = try #require(PairLink.parse(v.link.url))
        #expect(link.mid == v.link.mid)
        #expect(toHex(link.secret) == v.link.secret)
        #expect(link.fp == v.link.fp)
        #expect(link.talk)
        #expect(PairLink.parse(v.link.plain).map { !$0.talk && $0.secret == link.secret } == true)
        #expect(link.ticket == v.link.ticket)
        #expect(toHex(Wire.hkdf(link.secret, info: "dibs-relay-v1 pair id", count: 16)) == v.link.pid)
        #expect(toHex(Wire.hkdf(link.secret, info: "dibs-relay-v1 pair key")) == v.link.kp)
        for bad in v.link.bad { #expect(PairLink.parse(bad) == nil, "\(bad)") }

        let box = try #require(Wire.unb64u(v.link.box))
        #expect(TypedCode.open(box: box, code: v.link.code) == link)
        // A wrong last character: the box stays shut.
        let wrong = String(v.link.code.dropLast()) + (v.link.code.hasSuffix("0") ? "1" : "0")
        #expect(TypedCode.open(box: box, code: wrong) == nil)
    }

    @Test func pairingSendsWhatThePageSent() async throws {
        let p = v.pair
        let link = try #require(PairLink.parse(v.link.url))
        let device = try SoftwareDeviceKey(key: Curve25519.Signing.PrivateKey(rawRepresentation: hex(p.deviceSeed)))
        #expect(toHex(device.publicKey) == p.devicePub)
        let chan = Scripted([(true, Data()), (false, hsMessage(p.pair2))])
        let record = try await Handshake.pair(chan: chan, link: link, name: p.name, key: device, talkPub: Wire.unb64u(p.talkPub, count: 65),
                                              random: entropy([hex(p.rt), hex(p.nameIv), hex(p.nb), hex(p.tkIv)]), now: 1)
        let pair1 = sentJSON(try #require(await chan.sent.first))
        // tk: the talking key, sealed, which the transcript covers too.
        for k in ["t", "pid", "d", "nb", "name", "tk"] { #expect(pair1[k] == p.pair1[k], "pair1.\(k)") }
        // The signature is the phone's own (randomized), so it's checked, not compared.
        let sig = try #require(Wire.unb64u(pair1["sig"] ?? "", count: 64))
        #expect(try Curve25519.Signing.PublicKey(rawRepresentation: device.publicKey).isValidSignature(sig, for: hex(p.t1)))
        let mac = HMAC<SHA256>.authenticationCode(for: hex(p.t1) + sig, using: SymmetricKey(data: hex(v.link.kp)))
        #expect(pair1["mac"] == Wire.b64u(Data(mac)))
        for k in ["mid", "m", "fp", "did", "rt"] {
            let got = [record.mid, record.m, record.fp, record.did, record.rt][["mid", "m", "fp", "did", "rt"].firstIndex(of: k)!]
            #expect(got == p.record[k], "record.\(k)")
        }
    }

    @Test func aPairingAnswerFromAnotherKeyIsRefused() async throws {
        let p = v.pair
        let link = try #require(PairLink.parse(v.link.url))
        let device = try SoftwareDeviceKey(key: Curve25519.Signing.PrivateKey(rawRepresentation: hex(p.deviceSeed)))
        for (k, value) in [("mac", Wire.b64u(Data(count: 32))), ("m", Wire.b64u(Data(count: 32))), ("did", "AAAAAAAAAAAAAAAAAAAAAA")] {
            var answer = p.pair2
            answer[k] = value
            let chan = Scripted([(true, Data()), (false, hsMessage(answer))])
            await #expect(throws: RelayError(.impostor, ""), "\(k)") {
                _ = try await Handshake.pair(chan: chan, link: link, name: p.name, key: device,
                                             random: entropy([hex(p.rt), hex(p.nameIv), hex(p.nb)]))
            }
        }
    }

    private func sessionChan(tamperReady: Bool = false) -> Scripted {
        var frames = v.session.frames.map { ($0.to == "mac", hex($0.hex)) }
        if tamperReady, let i = frames.firstIndex(where: { !$0.0 }) { frames[i].1[20] ^= 1 }
        return Scripted([(true, Data()), (false, hsMessage(v.session.hello2)), (true, Data())] + frames)
    }

    private func signer() throws -> PageSigner {
        let device = try Curve25519.Signing.PrivateKey(rawRepresentation: hex(v.pair.deviceSeed))
        return PageSigner(publicKey: device.publicKey.rawRepresentation, expect: hex(v.session.hs3),
                          signature: try #require(Wire.unb64u(v.session.hello3["sig"] ?? "", count: 64)))
    }

    private var record: PairRecord {
        PairRecord(mid: v.pair.record["mid"]!, m: v.pair.record["m"]!, fp: v.pair.record["fp"]!, did: v.pair.record["did"]!,
                   rt: v.pair.record["rt"]!, name: v.pair.name, paired: 0)
    }

    @Test func sessionKeysMatchTheMacs() throws {
        let s = v.session
        let eph = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(s.ephSeed))
        let em = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: #require(Wire.unb64u(s.hello2["em"]!)))
        let ss = try eph.sharedSecretFromKeyAgreement(with: em).withUnsafeBytes { Data($0) }
        let keys = Handshake.keys(shared: ss, th: hex(s.th), sigM: Wire.unb64u(s.hello2["sig"]!)!, sigD: Wire.unb64u(s.hello3["sig"]!)!)
        #expect(keys.out.withUnsafeBytes { toHex(Data($0)) } == s.kB2M)
        #expect(keys.inn.withUnsafeBytes { toHex(Data($0)) } == s.kM2B)
        #expect(toHex(keys.sid) == s.sid)
    }

    @Test func aSessionSendsAndReadsThePagesFrames() async throws {
        let s = v.session
        let chan = sessionChan()
        let session = try await Handshake.open(chan: chan, record: record, key: try signer(),
                                               ephemeral: Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(s.ephSeed)),
                                               random: entropy([hex(s.nb)]))
        let sent = await chan.sent
        #expect(sentJSON(sent[0]) == s.hello1)
        #expect(sentJSON(sent[1]) == s.hello3)

        let board = try await session.request("GET", "/api/board?posts=0")
        #expect(board.status == 200)
        let echo = try JSONSerialization.jsonObject(with: board.json) as? [String: Any]
        #expect(echo?["echo"] as? String == "/api/board?posts=0")
        let tell = JS.object([("to", .string("web-app")), ("text", .string("Ship it \"now\", then \\ check /tmp\nok\ttab\u{01}\u{7f}\u{2028} \u{e9} \u{65e5}\u{672c} \u{1D11E}"))])
        let refused = try await session.request("POST", "/api/tell", body: tell)
        #expect(refused.status == 403)

        let calls = await chan.sent.filter { $0.first == Wire.frame }.map(toHex)
        #expect(calls == Array(s.frames.filter { $0.to == "mac" }.map(\.hex).prefix(2)))
    }

    @Test func anAlteredFrameEndsTheSession() async throws {
        let s = v.session
        await #expect(throws: RelayError(.tampered, "")) {
            _ = try await Handshake.open(chan: sessionChan(tamperReady: true), record: record, key: try signer(),
                                         ephemeral: Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(s.ephSeed)),
                                         random: entropy([hex(s.nb)]))
        }
    }

    @Test func talkCallsAreSignedAsTheMacChecks() throws {
        let t = v.talk
        let body: [(String, JS)] = [("to", .string("web-app")), ("text", .string("Yes, ship it to /prod. \u{e9} \"now\"")), ("urgent", .bool(true))]
        #expect(String(decoding: TalkSigner.bodyBytes(body), as: UTF8.self) == t.bytes)
        #expect(toHex(Wire.tx(TalkSigner.label, t.did, t.method, t.path, Wire.sha256(TalkSigner.bodyBytes(body)), String(t.t))) == t.tx)
        let digest = TalkSigner.digest(did: t.did, method: t.method, path: t.path, body: body, t: t.t)
        #expect(toHex(digest) == t.digest)
        // The Mac took a signature made the way CryptoKit makes them (SHA-256 over D), and
        // refused the same one twice.
        let pub = try P256.Signing.PublicKey(x963Representation: #require(Wire.unb64u(v.pair.talkPub, count: 65)))
        let macTook = try P256.Signing.ECDSASignature(rawRepresentation: #require(Wire.unb64u(t.sig, count: 64)))
        #expect(pub.isValidSignature(macTook, for: digest))
        #expect(t.accepted.status == 200)
        #expect(t.replayed.status == 403)

        let key = SoftwareTalkKey(key: P256.Signing.PrivateKey())
        let signed = try TalkSigner.signed(body, key: key, did: t.did, method: t.method, path: t.path, t: t.t)
        let parsed = try #require(JSONSerialization.jsonObject(with: signed.data) as? [String: Any])
        #expect(parsed["to"] as? String == "web-app")
        let uv = try #require(parsed["uv"] as? [String: Any])
        #expect(uv["t"] as? Int64 == t.t)
        #expect(uv["kind"] as? String == "raw")
        let sig = try P256.Signing.ECDSASignature(rawRepresentation: #require(Wire.unb64u(uv["sig"] as? String ?? "", count: 64)))
        #expect(try P256.Signing.PublicKey(x963Representation: key.publicKey).isValidSignature(sig, for: digest))
    }

    // An answer is signed with the question it answers: change either and the signature fails,
    // so a question rewritten on the Mac after the person read it can't collect their yes.
    @Test func anAnswerIsSignedWithTheQuestionItAnswers() throws {
        let key = SoftwareTalkKey(key: P256.Signing.PrivateKey())
        let pub = try P256.Signing.PublicKey(x963Representation: key.publicKey)
        let did = "Bd3fXk9QAAAAAAAAAAAAAA", path = "/api/questions/12/answer", t: Int64 = 1_764_000_000_000
        let body = TalkSigner.answer("yes", asked: "Ship build 12 to TestFlight now?")
        #expect(String(decoding: TalkSigner.bodyBytes(body), as: UTF8.self) == #"{"asked":"Ship build 12 to TestFlight now?","text":"yes"}"#)
        let signed = try TalkSigner.signed(body, key: key, did: did, method: "POST", path: path, t: t)
        let parsed = try #require(JSONSerialization.jsonObject(with: signed.data) as? [String: Any])
        #expect(parsed["asked"] as? String == "Ship build 12 to TestFlight now?")
        let uv = try #require(parsed["uv"] as? [String: Any])
        let sig = try P256.Signing.ECDSASignature(rawRepresentation: #require(Wire.unb64u(uv["sig"] as? String ?? "", count: 64)))
        #expect(pub.isValidSignature(sig, for: TalkSigner.digest(did: did, method: "POST", path: path, body: body, t: t)))
        let swapped = TalkSigner.answer("yes", asked: "Delete the production database now?")
        #expect(!pub.isValidSignature(sig, for: TalkSigner.digest(did: did, method: "POST", path: path, body: swapped, t: t)))
        let other = TalkSigner.answer("no", asked: "Ship build 12 to TestFlight now?")
        #expect(!pub.isValidSignature(sig, for: TalkSigner.digest(did: did, method: "POST", path: path, body: other, t: t)))
    }

    // The worked example in docs/relay.md, "A talk call".
    @Test func theDocsWorkedExample() {
        let body: [(String, JS)] = [("to", .string("web-app")), ("text", .string("ship it"))]
        #expect(String(decoding: TalkSigner.bodyBytes(body), as: UTF8.self) == #"{"text":"ship it","to":"web-app"}"#)
        #expect(toHex(Wire.sha256(TalkSigner.bodyBytes(body))) == "b764bd7416ac79f5a6ce4f79a85ca530305ae10722bcfa0dfe6f9eb62b8fe7ad")
        let digest = TalkSigner.digest(did: "Bd3fXk9QAAAAAAAAAAAAAA", method: "POST", path: "/api/tell", body: body, t: 1_764_000_000_000)
        #expect(toHex(digest) == "e11efca4add6fadc2124f625f992313fc9f0e1a051e2bce05580bd6c713aa856")
    }
}

// A file read through the relay comes in pieces of up to 2 MB padded into the top bucket. The
// socket must take that whole frame: iOS's default 1 MB cap dropped every PDF over about 750 KB.
@Test func theSocketTakesTheBiggestFrameTheMacSends() {
    #expect(Wire.maxFrame >= Wire.buckets.last! + 9 + 16)
    #expect(Wire.maxFrame > 1_048_576)
}
