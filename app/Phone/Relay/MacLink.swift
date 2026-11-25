import CryptoKit
import Foundation

// The phone's way to one paired Mac: keeps one session up, reconnecting with fresh
// keys when it drops, and backing off when the Mac or the relay can't be reached, so
// a screen polling every few seconds doesn't hammer the relay.
actor MacLink {
    // Waiting for the Mac and the whole handshake together.
    static let handshakeTime: Duration = .seconds(30)
    private static let backoffMin = 1.0, backoffMax = 30.0

    let mac: PairedMac
    private var session: Session?
    private var connecting: Task<Session, Error>?
    private var retryAt = Date.distantPast
    private var backoff = backoffMin
    private var lastError: RelayError?

    // session: the one pairing opened, on the connection it paired over.
    init(mac: PairedMac, session: Session? = nil) {
        self.mac = mac
        self.session = session
    }

    func call(_ method: String, _ path: String, body: JS? = nil) async throws -> Session.Answer {
        let s = try await ensure()
        do {
            return try await s.request(method, path, body: body)
        } catch {
            if await s.isDead { session = nil }
            throw error
        }
    }

    // The session, or the reason there's none. A failed attempt stays the answer until
    // its backoff is up.
    func ensure() async throws -> Session {
        if let session, await !session.isDead { return session }
        session = nil
        if let connecting { return try await connecting.value }
        if Date() < retryAt, let lastError { throw lastError }
        let mac = mac
        let t = Task { try await Self.connect(mac) }
        connecting = t
        do {
            let s = try await t.value
            connecting = nil
            session = s
            backoff = Self.backoffMin
            lastError = nil
            return s
        } catch {
            connecting = nil
            retryAt = Date().addingTimeInterval(backoff)
            backoff = min(backoff * 2, Self.backoffMax)
            lastError = error as? RelayError ?? RelayError(.network, error.localizedDescription)
            throw lastError!
        }
    }

    // Try again now: the person pulled to refresh or came back to the app.
    func retrySoon() {
        retryAt = .distantPast
    }

    func close() async {
        connecting?.cancel()
        await session?.die(RelayError(.closed, "closed"))
        session = nil
    }

    private static func connect(_ mac: PairedMac) async throws -> Session {
        let sock = RelaySocket(mid: mac.record.mid, first: .object([("t", .string("hello")), ("rt", .string(mac.record.rt))]))
        await sock.begin()
        return try await within(handshakeTime, closing: sock) {
            try await sock.waitForMac()
            return try await Handshake.open(chan: sock, record: mac.record, key: mac.device)
        }
    }

    // Tries for a link the relay says no pairing is open for: it hears of a new link
    // within a second or so of dibs pair --remote, and a fast scan can beat that.
    private static let pairTries = 4

    // Pairs with a scanned or typed link, then opens a session over the same connection,
    // as the page does: the relay admits it at once, before it has heard the new token.
    static func pair(_ link: PairLink, name: String, talk: TalkKey?, talkStore: (blob: Data?, software: Data?)) async throws -> (PairedMac, Session) {
        let device = Curve25519.Signing.PrivateKey()
        let talkPub = talk?.publicKey
        var tries = 0
        while true {
            tries += 1
            let sock = RelaySocket(mid: link.mid, first: .object([("t", .string("pair")), ("ticket", .string(link.ticket))]))
            await sock.begin()
            do {
                return try await within(handshakeTime, closing: sock) {
                    try await sock.waitForMac()
                    let key = SoftwareDeviceKey(key: device)
                    let record = try await Handshake.pair(chan: sock, link: link, name: name, key: key, talkPub: talkPub)
                    let mac = PairedMac(record: record, deviceKey: device.rawRepresentation, talkBlob: talkStore.blob, talkPub: talkPub,
                                        talkSoftware: talkStore.software)
                    return (mac, try await Handshake.open(chan: sock, record: record, key: key))
                }
            } catch let e as RelayError where e.code == .pairExpired && tries < pairTries {
                // Only the relay's own "no pairing open" is worth another try; the Mac's means the link is spent.
                guard await sock.refusal == .pairExpired else { throw e }
                try await Task.sleep(for: .milliseconds(1500 * tries))
            }
        }
    }

    // Runs `work`, closing the socket if it takes longer than `limit`, which fails it.
    private static func within<T: Sendable>(_ limit: Duration, closing sock: RelaySocket, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let timer = Task { () -> Bool in
            do { try await Task.sleep(for: limit) } catch { return false }
            await sock.close("the Mac took too long to answer")
            return true
        }
        do {
            let v = try await work()
            timer.cancel()
            return v
        } catch {
            timer.cancel()
            let late = await timer.value
            let e = error as? RelayError ?? RelayError(.malformed, error.localizedDescription)
            await sock.close(e.detail)
            throw late && e.code == .closed ? RelayError(.timeout, "the Mac took too long to answer") : e
        }
    }
}
