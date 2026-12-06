import Foundation
import Testing

// Opening a file an agent sent: it comes from the Mac in small pieces, a piece that fails is asked
// for again from where it stopped, and the file reaches the cache only whole (TestFlight, build 15:
// PDFs of 300 KB to 1 MB sometimes wouldn't open).
@Suite("Downloading a file")
struct DownloadTests {
    // Plays the Mac's /api/file answers (src/web.mjs bytesOf) for `bytes`, failing the calls `fail` says.
    final class Mac: @unchecked Sendable {
        let bytes: Data
        let lock = NSLock()
        var asked: [String] = []
        var fail: (Int, String) -> Error?

        init(_ bytes: Data, fail: @escaping (Int, String) -> Error? = { _, _ in nil }) {
            self.bytes = bytes
            self.fail = fail
        }

        func get(_ range: String) throws -> Download.Answer {
            let n: Int = lock.withLock {
                asked.append(range)
                return asked.count
            }
            if let e = fail(n, range) { throw e }
            let p = range.split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
            let start = p[0] ?? 0, end = min(bytes.count - 1, p[1] ?? bytes.count - 1)
            guard start < bytes.count else {
                return Download.Answer(status: 416, json: try JSONSerialization.data(withJSONObject: ["error": "that range isn't inside the file's \(bytes.count) bytes", "size": bytes.count]))
            }
            let json: [String: Any] = ["id": "f", "size": bytes.count, "start": start, "end": end,
                                       "data": bytes.subdata(in: start ..< end + 1).base64EncodedString()]
            return Download.Answer(status: 206, json: try JSONSerialization.data(withJSONObject: json))
        }
    }

    struct Dropped: Error {}

    final class Count: @unchecked Sendable {
        var n = 0
    }

    func bytes(_ n: Int) -> Data { Data((0 ..< n).map { UInt8($0 % 251) }) }

    func dest() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "dl-\(UUID().uuidString)", directoryHint: .isDirectory).appending(path: "report.pdf")
    }

    let noWait: @Sendable (Double) async throws -> Void = { _ in }

    @Test("a 1 MB PDF comes in 180 KB pieces, each answer small enough for the relay's 256 KB size")
    func pieces() async throws {
        let mac = Mac(bytes(979_185))
        let to = dest()
        try await Download.run(to: to, size: 979_185, resume: true, get: { try mac.get($0) }, wait: noWait)
        #expect(try Data(contentsOf: to) == mac.bytes)
        #expect(mac.asked.count == 6)
        #expect(mac.asked.first == "0-184319")
        #expect(mac.asked.last == "921600-979184")
        // The answer for a whole piece, as JSON, padded as the relay pads it, is the 256 KB bucket.
        let answer = try mac.get("0-184319").json
        #expect(Wire.pad(Data(#"{"t":"res","id":1,"status":206,"json":"#.utf8) + answer + Data("}".utf8))?.count == 262_144)
    }

    @Test("a dropped connection partway: that piece is asked for again, and the pieces before it are kept")
    func retriesThePiece() async throws {
        let mac = Mac(bytes(500_000)) { n, _ in n == 2 || n == 3 ? Dropped() : nil }
        let to = dest()
        try await Download.run(to: to, size: 500_000, resume: true, get: { try mac.get($0) }, wait: noWait)
        #expect(try Data(contentsOf: to) == mac.bytes)
        // Piece two failed twice and was asked for again from the same byte; piece one never again.
        #expect(mac.asked == ["0-184319", "184320-368639", "184320-368639", "184320-368639", "368640-499999"])
    }

    @Test("every try of a piece fails: nothing reaches the cache, and the next tap picks up where it stopped")
    func resumes() async throws {
        let mac = Mac(bytes(500_000)) { _, r in r.hasPrefix("184320") ? Dropped() : nil }
        let to = dest()
        await #expect(throws: Download.Failure.lost(got: 184_320, of: 500_000)) {
            try await Download.run(to: to, size: 500_000, resume: true, get: { try mac.get($0) }, wait: self.noWait)
        }
        #expect(!FileManager.default.fileExists(atPath: to.path))
        #expect(mac.asked.count == 1 + Download.tries)
        mac.fail = { _, _ in nil }
        mac.asked = []
        try await Download.run(to: to, size: 500_000, resume: true, get: { try mac.get($0) }, wait: noWait)
        #expect(mac.asked == ["184320-368639", "368640-499999"])
        #expect(try Data(contentsOf: to) == mac.bytes)
    }

    @Test("a live file starts over: it may have changed on the Mac in between")
    func liveStartsOver() async throws {
        let mac = Mac(bytes(400_000)) { _, r in r.hasPrefix("184320") ? Dropped() : nil }
        let to = dest()
        await #expect(throws: Download.Failure.self) {
            try await Download.run(to: to, size: nil, resume: false, get: { try mac.get($0) }, wait: self.noWait)
        }
        mac.fail = { _, _ in nil }
        mac.asked = []
        try await Download.run(to: to, size: nil, resume: false, get: { try mac.get($0) }, wait: noWait)
        #expect(mac.asked.first == "0-184319")
        #expect(try Data(contentsOf: to) == mac.bytes)
    }

    @Test("the Mac's own size wins over the message's, and a piece whose bytes don't match its range is asked for again")
    func sizeCheck() async throws {
        let mac = Mac(bytes(300_000))
        let to = dest()
        // The message said 302,421 bytes, the Mac's answers say 300,000: they win, and the file is whole.
        try await Download.run(to: to, size: 302_421, resume: true, get: { try mac.get($0) }, wait: noWait)
        #expect(try Data(contentsOf: to).count == 300_000)

        // An answer whose bytes don't match its own range is asked for again, never written.
        let bad = Count()
        let liar = Mac(bytes(10_000))
        let to2 = dest()
        try await Download.run(to: to2, size: 10_000, resume: true, get: { r in
            var a = try liar.get(r)
            if bad.n == 0 {
                bad.n += 1
                var j = try JSONSerialization.jsonObject(with: a.json) as! [String: Any]
                j["data"] = Data(count: 10).base64EncodedString()
                a.json = try JSONSerialization.data(withJSONObject: j)
            }
            return a
        }, wait: noWait)
        #expect(try Data(contentsOf: to2) == liar.bytes)
        #expect(liar.asked.count == 2)
    }

    // w2: a PDF a week old read "Moved or deleted on the Mac", though dibs had kept a copy it then let go.
    @Test("a kept file the Mac no longer has fails at once, in the Mac's words; a live one is gone")
    func goneIsFinal() async throws {
        let asked = Count()
        let week = "dibs keeps a sent file for a week, and this one is older than that or was never sent. Ask the agent to send it again."
        await #expect(throws: Download.Failure.said(week)) {
            try await Download.run(to: self.dest(), size: 1000, resume: true, get: { _ in
                asked.n += 1
                return Download.Answer(status: 404, json: try JSONSerialization.data(withJSONObject: ["error": week]))
            }, wait: self.noWait)
        }
        #expect(asked.n == 1)
        await #expect(throws: Download.Failure.gone) {
            try await Download.run(to: self.dest(), size: 1000, resume: false, get: { _ in
                Download.Answer(status: 404, json: Data(#"{"error":"that file is gone from this Mac"}"#.utf8))
            }, wait: self.noWait)
        }
    }

    @Test("an empty file opens: the Mac has no range to give, and says its size is 0")
    func empty() async throws {
        let mac = Mac(Data())
        let to = dest()
        try await Download.run(to: to, size: nil, resume: true, get: { try mac.get($0) }, wait: noWait)
        #expect(try Data(contentsOf: to).isEmpty)
    }

    @Test("waits between tries grow: 1, 2, 4, then 8 seconds")
    func pauses() {
        #expect((1 ... 5).map(Download.pause(after:)) == [1, 2, 4, 8, 8])
    }

    @Test("prefetched: small files from the last two days, newest first, never live links or big files")
    func worth() throws {
        let now: Double = 1_800_000_000_000
        let json = """
        {"threads": [{"agent": "a", "to": "a", "alive": true, "unread": 0, "last": \(now), "messages": [
          {"id": "1", "at": \(now - 3 * 86_400_000), "from": "agent", "kind": "note", "text": "old",
           "attachments": [{"id": "old", "kind": "pdf", "name": "old.pdf", "size": 1000}]},
          {"id": "2", "at": \(now - 3_600_000), "from": "agent", "kind": "note", "text": "plan",
           "attachments": [{"id": "plan", "kind": "pdf", "name": "plan.pdf", "size": 979185},
                           {"id": "big", "kind": "file", "name": "build.zip", "size": 40000000},
                           {"id": "dir", "kind": "link", "name": "src", "isDir": true}]},
          {"id": "3", "at": \(now - 60_000), "from": "agent", "kind": "note", "text": "shot",
           "attachments": [{"id": "shot", "kind": "image", "name": "a.png", "size": 600000},
                           {"id": "plan", "kind": "pdf", "name": "plan.pdf", "size": 979185}]}]}]}
        """
        let list = try JSONDecoder().decode(ThreadList.self, from: Data(json.utf8))
        #expect(Download.worth(list.threads, now: now).map(\.id) == ["shot", "plan"])
    }
}
