import CryptoKit
import Foundation

// The byte-level pieces of the relay protocol (docs/relay.md), ported from
// web/transport.js. Each one has to match the page and src/relay.mjs byte for
// byte; PhoneTests/VectorTests.swift checks them against bytes the page made.
enum Wire {
    static let handshake: UInt8 = 1, frame: UInt8 = 2
    static let browserToMac: UInt8 = 1, macToBrowser: UInt8 = 2
    static let buckets = [1024, 4096, 16384, 65536, 262_144, 1_048_576, 4_194_304]
    static let maxRequest = 65536
    // The biggest frame the Mac sends: the top bucket plus its 9-byte head and 16-byte tag. A file
    // read through the relay arrives in pieces of up to 2 MB, padded into that bucket, so a socket
    // with iOS's default 1 MB cap drops the connection on any file over about 750 KB.
    static let maxFrame = buckets.last! + 9 + 16
    // Device names are padded to this many bytes before they're sealed (src/relay.mjs NAME_PAD).
    static let namePad = 64

    static func b64u(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // Strict, as the page is: only the base64url alphabet, the bytes re-encode to the
    // same string, and exactly `count` bytes when given. Anything else is nil.
    static func unb64u(_ s: String, count: Int? = nil) -> Data? {
        guard s.utf8.allSatisfy({ isB64u($0) }), s.utf8.count % 4 != 1 else { return nil }
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        t += String(repeating: "=", count: (4 - t.utf8.count % 4) % 4)
        guard let d = Data(base64Encoded: t), b64u(d) == s else { return nil }
        return count == nil || d.count == count ? d : nil
    }

    private static func isB64u(_ c: UInt8) -> Bool {
        (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || (c >= 0x30 && c <= 0x39) || c == 0x2D || c == 0x5F
    }

    // tx(label, f1, f2, ...): every item as a 4-byte big-endian length and its bytes,
    // so two different transcripts never encode the same.
    static func tx(_ label: String, _ fields: any TxField...) -> Data {
        tx(label, fields)
    }

    static func tx(_ label: String, _ fields: [any TxField]) -> Data {
        var out = Data()
        for f in [Data(label.utf8)] + fields.map(\.txBytes) {
            out.append(u32(f.count))
            out.append(f)
        }
        return out
    }

    static func u32(_ n: Int) -> Data { Data([UInt8(n >> 24 & 0xFF), UInt8(n >> 16 & 0xFF), UInt8(n >> 8 & 0xFF), UInt8(n & 0xFF)]) }

    static func sha256(_ d: Data) -> Data { Data(SHA256.hash(data: d)) }

    static func fingerprint(_ idPub: Data) -> String { b64u(sha256(Data("dibs-fp-v1\0".utf8) + idPub)) }

    static func hkdf(_ ikm: Data, salt: Data = Data(), info: String, count: Int = 32) -> Data {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: Data(info.utf8), outputByteCount: count)
            .withUnsafeBytes { Data($0) }
    }

    // A message as the page sends it: a 4-byte length, the JSON, then zeros up to the
    // next bucket, so the relay learns little from sizes.
    static func pad(_ json: Data, max: Int = buckets.last!) -> Data? {
        guard let size = buckets.first(where: { $0 >= json.count + 4 }), size <= max else { return nil }
        var out = u32(json.count) + json
        out.append(Data(count: size - out.count))
        return out
    }

    static func unpad(_ b: Data) -> Data? {
        guard b.count >= 4, buckets.contains(b.count) else { return nil }
        let b = Data(b)
        let n = Int(b[0]) << 24 | Int(b[1]) << 16 | Int(b[2]) << 8 | Int(b[3])
        guard n <= b.count - 4 else { return nil }
        return b.subdata(in: 4 ..< 4 + n)
    }

    static func seq(_ n: UInt64) -> Data { Data((0 ..< 8).map { UInt8(n >> (8 * (7 - $0)) & 0xFF) }) }
    static func nonce(_ n: UInt64) -> Data { Data(count: 4) + seq(n) }
    static func head(_ n: UInt64) -> Data { Data([frame]) + seq(n) }
    static func aad(sid: Data, dir: UInt8, head: Data) -> Data { Data("dibs-frame-v1".utf8) + sid + Data([dir]) + head }
}

protocol TxField { var txBytes: Data { get } }
extension Data: TxField { var txBytes: Data { self } }
extension String: TxField { var txBytes: Data { Data(utf8) } }

// The pairing link `dibs pair --remote` prints: https://app.dibs.cc/#p=<mid>.<secret>.<fp>,
// with .t at the end from --allow-talk. The QR code holds it whole; a typed code opens into
// its fragment.
struct PairLink: Sendable, Equatable {
    var mid: String
    var secret: Data
    var fp: String
    // From --allow-talk: the phone makes its talking key before it pairs.
    var talk = false

    // A scanned URL, a bare fragment ("#p=..."), or what a code's box holds ("<mid>.<secret>.<fp>").
    static func parse(_ text: String) -> PairLink? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let hash = s.firstIndex(of: "#") { s = String(s[hash...]) }
        if s.hasPrefix("#p=") { s.removeFirst(3) }
        var parts = s.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        let talk = parts.count == 4 && parts[3] == "t"
        if talk { parts.removeLast() }
        guard parts.count == 3, parts[0].count == 22, parts[1].count == 43, parts[2].count == 43,
              Wire.unb64u(parts[0], count: 16) != nil, let secret = Wire.unb64u(parts[1], count: 32),
              Wire.unb64u(parts[2], count: 32) != nil else { return nil }
        return PairLink(mid: parts[0], secret: secret, fp: parts[2], talk: talk)
    }

    // What admits a pairing connection at the relay (src/relay.mjs pairTicket).
    var ticket: String { Wire.b64u(Wire.hkdf(secret, info: "dibs-relay-v1 pair ticket")) }
}

// JSON written exactly as JSON.stringify writes it, keys in the order given. The Mac
// hashes a talk call's body by stringifying what it parsed, so the phone has to
// produce those same bytes, not merely equivalent JSON.
indirect enum JS: Sendable {
    case null
    case bool(Bool)
    case int(Int64)
    case string(String)
    case array([JS])
    case object([(String, JS)])

    var text: String {
        switch self {
        case .null: "null"
        case let .bool(b): b ? "true" : "false"
        case let .int(n): String(n)
        case let .string(s): JS.quote(s)
        case let .array(a): "[" + a.map(\.text).joined(separator: ",") + "]"
        case let .object(o): "{" + o.map { JS.quote($0.0) + ":" + $0.1.text }.joined(separator: ",") + "}"
        }
    }

    var data: Data { Data(text.utf8) }

    // ECMAScript's QuoteJSONString: the five short escapes, \u00xx for other control
    // characters, everything else as is (Swift strings hold no lone surrogates).
    static func quote(_ s: String) -> String {
        var out = "\""
        for u in s.unicodeScalars {
            switch u {
            case "\u{08}": out += "\\b"
            case "\t": out += "\\t"
            case "\n": out += "\\n"
            case "\u{0C}": out += "\\f"
            case "\r": out += "\\r"
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            default:
                if u.value < 0x20 { out += String(format: "\\u%04x", u.value) } else { out.unicodeScalars.append(u) }
            }
        }
        return out + "\""
    }
}
