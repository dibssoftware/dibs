import Foundation

// One connection to the relay as a Chan: binary messages are the Mac's, text ones
// are the relay's own notes ({t: "mac", up}, {t: "refused", why}). Nothing the relay
// writes reaches the person as words.
actor RelaySocket: Chan {
    static let origin = "https://app.dibs.cc"
    static let base = "wss://app.dibs.cc"
    // The relay closes a tab after 10 idle minutes and wants a ping well inside that.
    private static let pingEvery: Duration = .seconds(25)

    private let task: URLSessionWebSocketTask
    private var inbox: [Data] = []
    private var waiters: [CheckedContinuation<Data, Error>] = []
    private var upWaiters: [CheckedContinuation<Void, Error>] = []
    private var closed: RelayError?
    private var refused: RelayError.Code?
    private(set) var macUp: Bool?
    private var started = false
    private var loops: [Task<Void, Never>] = []

    // first: what the relay hears first, a paired device's relay token or a pairing ticket.
    init(mid: String, first: JS, session: URLSession = .shared) {
        var req = URLRequest(url: URL(string: "\(Self.base)/ws/b/\(mid)")!)
        // The relay admits tabs only from the page's own origin; the app speaks for it.
        req.setValue(Self.origin, forHTTPHeaderField: "Origin")
        task = session.webSocketTask(with: req)
        task.maximumMessageSize = Wire.maxFrame
        task.resume()
        let task = task
        Task { try? await task.send(.string(first.text)) }
    }

    func begin() {
        loops = [Task { await self.receiveLoop() }, Task { await self.pingLoop() }]
    }

    private func receiveLoop() async {
        while closed == nil {
            do {
                switch try await task.receive() {
                case let .data(d): deliver(d)
                case let .string(s): note(s)
                @unknown default: break
                }
            } catch {
                shut("the connection closed")
            }
        }
    }

    private func pingLoop() async {
        while closed == nil {
            try? await Task.sleep(for: Self.pingEvery)
            if closed == nil { try? await task.send(.string(#"{"t":"ping"}"#)) }
        }
    }

    private func deliver(_ d: Data) {
        if waiters.isEmpty { inbox.append(d) } else { waiters.removeFirst().resume(returning: d) }
    }

    private func note(_ s: String) {
        guard let m = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any] else { return }
        if m["t"] as? String == "refused" {
            // Only these two reasons are believed, and the app shows its own words for them.
            refused = m["why"] as? String == "unpaired" ? .unpaired : m["why"] as? String == "no-pairing" ? .pairExpired : nil
            return
        }
        guard m["t"] as? String == "mac" else { return }
        let up = m["up"] as? Bool ?? false
        macUp = up
        if up {
            for w in upWaiters { w.resume() }
            upWaiters.removeAll()
        } else if started || !inbox.isEmpty || !waiters.isEmpty {
            // The Mac dropping mid-session ends it: the next call reconnects with new keys.
            shut("your Mac disconnected from the relay")
        } else {
            let e = RelayError(.offline)
            for w in upWaiters { w.resume(throwing: e) }
            upWaiters.removeAll()
        }
    }

    // Resolves once the relay says the Mac is connected.
    func waitForMac() async throws {
        if macUp == true { return }
        if let closed { throw closed }
        try await withCheckedThrowingContinuation { upWaiters.append($0) }
    }

    func send(_ data: Data) async {
        started = true
        guard closed == nil else { return }
        try? await task.send(.data(data))
    }

    func recv() async throws -> Data {
        if !inbox.isEmpty { return inbox.removeFirst() }
        if let closed { throw closed }
        return try await withCheckedThrowingContinuation { waiters.append($0) }
    }

    func close(_ why: String) async {
        shut(why)
    }

    private func shut(_ why: String) {
        guard closed == nil else { return }
        let e = refused.map { RelayError($0) } ?? (macUp == false ? RelayError(.offline, why) : RelayError(.closed, why))
        closed = e
        task.cancel(with: .normalClosure, reason: nil)
        for l in loops { l.cancel() }
        for w in waiters { w.resume(throwing: e) }
        for w in upWaiters { w.resume(throwing: e) }
        waiters.removeAll()
        upWaiters.removeAll()
    }

    var refusal: RelayError.Code? { refused }
}
