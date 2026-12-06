import Foundation

// A file's bytes from the Mac through the relay, a piece at a time (build 16).
//
// Build 15 asked for a whole file in one call. The relay pads every answer up to the next of its
// sizes (Wire.buckets), so a 956 KB PDF came as one 4 MB frame under one 35 second timer, and a
// session that dropped partway (the Mac's relay connection reconnects several times a day) threw
// all of it away. Now each piece is small enough that its base64 fills the 256 KB size, a piece
// that fails is asked for again from where it stopped, and the file reaches the cache only whole,
// at the size the Mac said.
enum Download {
    // 180 KiB is 245,760 bytes of base64, which leaves the answer's other fields (name, mime, the
    // range) 16 KB of the 262,144-byte bucket. One byte of base64 past it and the answer is a 1 MB frame.
    static let chunk = 180 * 1024
    // Tries per piece. A dropped session costs one, and the Mac's relay is back in about two
    // seconds (relay.log), well inside the waits below.
    static let tries = 5
    // Fetched in the background when a message brings it, so a tap opens it from the phone.
    static let prefetchUnder = 3 * 1024 * 1024
    // Messages older than this aren't prefetched: the person has likely seen them, or never will.
    static let prefetchWithin: Double = 48 * 3600 * 1000

    struct Answer: Sendable {
        var status: Int
        var json: Data
    }

    // Final: none of these gets better by asking again.
    enum Failure: Error, Equatable {
        case gone, refused
        // The Mac's own words about it (a 416, say), or the app's for a Mac that's offline.
        case said(String)
        // Every try of one piece failed.
        case lost(got: Int, of: Int?)
        // The pieces added up to a different size than the Mac said.
        case short(got: Int, want: Int)
    }

    struct Piece: Decodable {
        var data: String?
        var size: Int?
        var start: Int?
        var end: Int?
        var error: String?
    }

    // The range to ask for next: a piece from `start`, never past the end when the size is known.
    static func range(from start: Int, size: Int?, chunk: Int = chunk) -> String {
        let end = start + chunk - 1
        return "\(start)-\(size.map { min($0 - 1, end) } ?? end)"
    }

    // The bytes in an answer, or nil when it isn't the piece asked for: base64 that doesn't decode,
    // a different start, or fewer bytes than its own range says.
    static func bytes(_ p: Piece, from start: Int) -> Data? {
        guard let d = Data(base64Encoded: p.data ?? "") else { return nil }
        if let s = p.start, s != start { return nil }
        if let s = p.start, let e = p.end, d.count != e - s + 1 { return nil }
        return d
    }

    // Where the pieces go until the file is whole: beside it, so the move is a rename.
    static func part(_ dest: URL) -> URL { dest.deletingLastPathComponent().appending(path: ".part-" + dest.lastPathComponent) }

    // Fetches into `dest`. `get` asks the Mac for one range ("0-184319"); `wait` sleeps between tries
    // of a piece; `progress` hears the bytes so far and the size once known. With `resume`, pieces
    // a failed attempt already wrote are kept and the next attempt starts after them: only for a
    // file kept on the Mac by its hash, never a live one that may have changed in between.
    static func run(to dest: URL, size known: Int?, resume: Bool, chunk: Int = chunk, tries: Int = tries,
                    get: @Sendable (String) async throws -> Answer,
                    wait: @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
                    progress: @Sendable (Int, Int?) -> Void = { _, _ in }) async throws {
        let fm = FileManager.default
        try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        let part = part(dest)
        if !resume { try? fm.removeItem(at: part) }
        if !fm.fileExists(atPath: part.path) { fm.createFile(atPath: part.path, contents: nil) }
        let out = try FileHandle(forWritingTo: part)
        defer { try? out.close() }
        var got = Int(try out.seekToEnd())
        var size = known
        // A part longer than the file is from something else under the same name.
        if let s = size, got > s { try out.truncate(atOffset: 0); got = 0 }
        progress(got, size)
        while size.map({ got < $0 }) ?? true {
            var attempt = 0
            var piece: Data?
            while piece == nil {
                attempt += 1
                do {
                    let r = try await get(range(from: got, size: size, chunk: chunk))
                    switch r.status {
                    case 404:
                        // A kept file never moves: the Mac says why it's missing (over a week old,
                        // say). Before build 17 every 404 read "Moved or deleted on the Mac" (w2).
                        if resume, let p = try? JSONDecoder().decode(Piece.self, from: r.json), let e = p.error, !e.isEmpty { throw Failure.said(e) }
                        throw Failure.gone
                    case 403: throw Failure.refused
                    case 200, 206:
                        if let p = try? JSONDecoder().decode(Piece.self, from: r.json), let d = bytes(p, from: got) {
                            if let s = p.size { size = s }
                            piece = d
                        }
                    case 400 ..< 500:
                        let p = try? JSONDecoder().decode(Piece.self, from: r.json)
                        // An empty file has no range to ask for: the Mac says so with its size, 0.
                        if r.status == 416, p?.size == 0, got == 0 {
                            size = 0
                            piece = Data()
                            break
                        }
                        throw Failure.said(p?.error ?? "Your Mac couldn't send it (\(r.status)).")
                    default: break
                    }
                } catch let f as Failure {
                    throw f
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    // A dropped session or a call that timed out: this piece is asked for again.
                }
                if piece == nil {
                    guard attempt < tries else { throw Failure.lost(got: got, of: size) }
                    try await wait(pause(after: attempt))
                }
            }
            guard let piece else { break }
            // An empty file has no pieces: its one answer says size 0 with no data.
            if piece.isEmpty && (size ?? 0) > got { throw Failure.short(got: got, want: size ?? 0) }
            try out.write(contentsOf: piece)
            got += piece.count
            progress(got, size)
            if piece.isEmpty { break }
        }
        try out.synchronize()
        let want = size ?? got
        guard got == want else {
            try? fm.removeItem(at: part)
            throw Failure.short(got: got, want: want)
        }
        try? fm.removeItem(at: dest)
        try fm.moveItem(at: part, to: dest)
    }

    // Seconds before the next try of a piece: 1, 2, 4, then 8.
    static func pause(after attempt: Int) -> Double { min(8, Double(1 << max(0, attempt - 1))) }

    // What's worth fetching before anyone taps it: files (not live links or folders) under
    // prefetchUnder from messages in the last prefetchWithin, newest first, each once.
    static func worth(_ threads: [AgentThread], now: Double) -> [Attachment] {
        var seen = Set<String>()
        return threads.flatMap(\.messages)
            .filter { now - $0.at <= prefetchWithin }
            .sorted { $0.at > $1.at }
            .flatMap(\.attachments)
            .filter { a in
                !a.live && !a.gone && !a.refused && a.kind != .folder && !a.id.hasPrefix("text-")
                    && (a.size ?? .infinity) <= Double(prefetchUnder) && seen.insert(a.id).inserted
            }
    }
}
