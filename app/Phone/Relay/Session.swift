import CryptoKit
import Foundation

// An encrypted session with the Mac: calls go out as frames, answers come back by id.
// Every frame carries the next sequence number in its nonce and associated data, and
// anything else (a replayed, dropped, reordered or altered frame) ends the session.
actor Session {
    struct Answer: Sendable {
        var status: Int
        // The answer's `json`, as JSON bytes ("null" when there was none).
        var json: Data
    }

    // A call the Mac hasn't answered by then fails, so the screen can say so.
    static let callTime: Duration = .seconds(35)

    private let chan: Chan
    private let keys: Handshake.Keys
    private var seqOut: UInt64 = 0
    private var seqIn: UInt64 = 0
    private var nextId = 1
    private var pending: [Int: CheckedContinuation<Answer, Error>] = [:]
    private(set) var dead: RelayError?
    private var reader: Task<Void, Never>?
    private var sending: Task<Void, Never>?

    init(chan: Chan, keys: Handshake.Keys) {
        self.chan = chan
        self.keys = keys
    }

    // The Mac's first frame must be its 'ready': proof it derived the same keys.
    func confirm() async throws {
        do {
            let first = try open(try await chan.recv())
            guard (try? JSONSerialization.jsonObject(with: first) as? [String: Any])?["t"] as? String == "ready" else {
                throw RelayError(.malformed, "the Mac didn't confirm the session")
            }
        } catch {
            die(error as? RelayError ?? RelayError(.closed, "the connection closed"))
            throw error
        }
        reader = Task { await self.readLoop() }
    }

    private func readLoop() async {
        do {
            while !Task.isCancelled {
                let msg = try open(try await chan.recv())
                guard let m = try JSONSerialization.jsonObject(with: msg) as? [String: Any], m["t"] as? String == "res",
                      let id = m["id"] as? Int, let c = pending.removeValue(forKey: id) else { continue }
                let json = (try? JSONSerialization.data(withJSONObject: m["json"] ?? NSNull(), options: .fragmentsAllowed)) ?? Data("null".utf8)
                c.resume(returning: Answer(status: m["status"] as? Int ?? 0, json: json))
            }
        } catch {
            die(error as? RelayError ?? RelayError(.closed, "the connection closed"))
        }
    }

    // The plaintext JSON of the next frame from the Mac, or the session dies.
    private func open(_ b: Data) throws -> Data {
        let b = Data(b)
        guard b.count >= 25, b[0] == Wire.frame else { throw RelayError(.tampered, "not an encrypted frame") }
        let head = b.prefix(9)
        guard head.dropFirst() == Wire.seq(seqIn) else { throw RelayError(.tampered, "a frame came out of order or twice") }
        let plain: Data
        do {
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: Wire.nonce(seqIn)), ciphertext: b.dropFirst(9).dropLast(16), tag: b.suffix(16))
            plain = try AES.GCM.open(box, using: keys.inn, authenticating: Wire.aad(sid: keys.sid, dir: Wire.macToBrowser, head: head))
        } catch { throw RelayError(.tampered, "a frame failed to decrypt") }
        seqIn += 1
        guard let msg = Wire.unpad(plain) else { throw RelayError(.tampered, "a frame held no message") }
        return msg
    }

    // The frame for one call: sealed under the next sequence number.
    func seal(_ message: JS) throws -> Data {
        guard let plain = Wire.pad(message.data, max: Wire.maxRequest) else { throw RelayError(.tooBig, "that request is too big to send") }
        let head = Wire.head(seqOut)
        let sealed = try AES.GCM.seal(plain, using: keys.out, nonce: AES.GCM.Nonce(data: Wire.nonce(seqOut)),
                                      authenticating: Wire.aad(sid: keys.sid, dir: Wire.browserToMac, head: head))
        seqOut += 1
        return head + sealed.ciphertext + sealed.tag
    }

    func request(_ method: String, _ path: String, body: JS? = nil) async throws -> Answer {
        if let dead { throw dead }
        let id = nextId
        nextId += 1
        let frame = try seal(.object([("t", .string("req")), ("id", .int(Int64(id))), ("method", .string(method)),
                                      ("path", .string(path)), ("body", body ?? .null)]))
        let timer = Task {
            try await Task.sleep(for: Self.callTime)
            self.fail(id, RelayError(.timeout, "the Mac didn't answer in time"))
        }
        defer { timer.cancel() }
        return try await withCheckedThrowingContinuation { c in
            pending[id] = c
            // Each send waits for the one before it, so frames leave in sequence order.
            let before = sending
            sending = Task {
                await before?.value
                await self.chan.send(frame)
            }
        }
    }

    private func fail(_ id: Int, _ e: Error) { pending.removeValue(forKey: id)?.resume(throwing: e) }

    func die(_ e: RelayError) {
        guard dead == nil else { return }
        dead = e
        reader?.cancel()
        Task { await chan.close(e.detail) }
        for c in pending.values { c.resume(throwing: e) }
        pending.removeAll()
    }

    var isDead: Bool { dead != nil }
}
