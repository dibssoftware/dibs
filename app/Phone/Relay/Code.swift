import CommonCrypto
import CryptoKit
import Foundation

// The 12-character code dibs pair --remote shows beside its QR code (docs/relay.md
// "The typed code"). The first 4 characters fetch a sealed box from the relay; the
// other 8 open it, here and nowhere else, into the same link the QR code holds.
enum TypedCode {
    static let salt = "dibs-code-v1"
    static let iterations: UInt32 = 600_000

    // What people type: any case, spaces and dashes, O read as 0, I and L as 1.
    static func normalize(_ s: String) -> String {
        let up = s.uppercased().unicodeScalars.filter { ("0" ... "9").contains($0) || ("A" ... "Z").contains($0) }
        return String(String.UnicodeScalarView(up)).replacingOccurrences(of: "O", with: "0")
            .replacingOccurrences(of: "I", with: "1").replacingOccurrences(of: "L", with: "1")
    }

    // Crockford base32: no I, L, O or U.
    static func isCode(_ c: String) -> Bool {
        c.count == 12 && c.unicodeScalars.allSatisfy { "0123456789ABCDEFGHJKMNPQRSTVWXYZ".unicodeScalars.contains($0) }
    }

    enum Failure: Error, Equatable {
        case format, network, limited, unknown, wrong

        var sentence: String {
            switch self {
            case .format: "The code is 12 letters and numbers, like 7KQM-2XRP-9DHT."
            case .network: "Couldn't reach dibs. Check your connection and try again."
            case .limited: "Too many tries from this network. Wait a minute and try again."
            case .unknown: "No Mac has that code open. It may have expired or been used. Run dibs pair --remote for a new one."
            case .wrong: "That code doesn't match. Check the last 8 characters against your Mac."
            }
        }
    }

    // The box opened with the code's key: the link's fragment, or nil for a wrong code.
    static func open(box: Data, code: String) -> PairLink? {
        let r = String(code.prefix(4)), k = String(code.dropFirst(4))
        guard box.count >= 29, let key = pbkdf2(k, salt: Data((salt + r).utf8)) else { return nil }
        let box = Data(box)
        guard let sealed = try? AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: box.prefix(12)), ciphertext: box.dropFirst(12).dropLast(16), tag: box.suffix(16)),
              let plain = try? AES.GCM.open(sealed, using: SymmetricKey(data: key), authenticating: Data((salt + r).utf8)),
              let frag = String(data: plain, encoding: .utf8) else { return nil }
        return PairLink.parse("#p=" + frag)
    }

    static func pbkdf2(_ password: String, salt: Data) -> Data? {
        let pw = Array(password.utf8)
        var out = [UInt8](repeating: 0, count: 32)
        let status = salt.withUnsafeBytes { s in
            CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), pw.map { CChar(bitPattern: $0) }, pw.count,
                                 s.bindMemory(to: UInt8.self).baseAddress, salt.count,
                                 CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), iterations, &out, out.count)
        }
        return status == kCCSuccess ? Data(out) : nil
    }
}

// Boxes already fetched, by drop name: the relay hands each out only 3 times, so a
// mistyped key is tried again against the box kept here.
actor CodeBoxes {
    static let shared = CodeBoxes()
    private var boxes: [String: Data] = [:]

    func link(for typed: String, session: URLSession = .shared) async throws -> PairLink {
        let c = TypedCode.normalize(typed)
        guard TypedCode.isCode(c) else { throw TypedCode.Failure.format }
        let r = String(c.prefix(4))
        if boxes[r] == nil { boxes[r] = try await fetch(r, session: session) }
        // 600,000 rounds: off the actor's caller, and it's the point of the code.
        let box = boxes[r]!
        guard let link = await Task.detached(operation: { TypedCode.open(box: box, code: c) }).value else { throw TypedCode.Failure.wrong }
        return link
    }

    private func fetch(_ r: String, session: URLSession) async throws -> Data {
        var req = URLRequest(url: URL(string: "\(RelaySocket.origin)/pair/code")!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(RelaySocket.origin, forHTTPHeaderField: "Origin")
        req.httpBody = JS.object([("r", .string(r))]).data
        let data: Data, res: URLResponse
        do { (data, res) = try await session.data(for: req) } catch { throw TypedCode.Failure.network }
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        if status == 429 { throw TypedCode.Failure.limited }
        guard status == 200, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let s = j["box"] as? String, let box = Wire.unb64u(s), box.count >= 29 else { throw TypedCode.Failure.unknown }
        return box
    }
}
