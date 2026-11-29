import Foundation

// Files agents send, fetched from the Mac on tap: a file kept with its message (/api/file/<id>) or
// one shared live from a folder (/api/link/<id>?path=). Through the relay the bytes come as
// base64 in small pieces (Download), retried from where they stopped. Kept in Caches, where iOS
// may clear them.
extension PhoneStore {
    enum FileError: LocalizedError {
        case gone, refused, failed(String)
        var errorDescription: String? {
            switch self {
            case .gone: "Moved or deleted on the Mac"
            case .refused: "Can't send this file to the phone"
            case .failed(let s): s
            }
        }
    }

    static func cached(_ a: Attachment, sub: String = "") -> URL {
        let dir = URL.cachesDirectory.appending(path: "dibs-files", directoryHint: .isDirectory)
            .appending(path: String((a.id + sub).unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.prefix(80)), directoryHint: .isDirectory)
        let name = sub.isEmpty ? a.name : (sub as NSString).lastPathComponent
        return dir.appending(path: name.isEmpty ? "file" : name)
    }

    // The file if it's on this phone already, without asking the Mac.
    func ready(_ a: Attachment, sub: String = "") -> URL? {
        let url = Self.cached(a, sub: sub)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    // How far along a download of it is (0 to 1), or nil when none is running.
    func progress(_ a: Attachment, sub: String = "") -> Double? { loading[Self.cached(a, sub: sub)] }

    // The file on this phone, fetched first if it isn't here yet. Two taps, or a tap during a
    // prefetch, share one download.
    func fetch(_ a: Attachment, sub: String = "") async throws -> URL {
        if let url = ready(a, sub: sub) { return url }
        let url = Self.cached(a, sub: sub)
        if let running = fetching[url] { return try await running.value }
        var known = sub.isEmpty ? a.size.map { Int($0) } : nil
        var chunk = Download.chunk
        let get: @Sendable (String) async throws -> Download.Answer
        #if DEBUG
        if demo {
            guard let made = Demo.file(a, sub: sub, to: url) else { throw FileError.gone }
            // DIBS_DEMO_SLOW=1: the demo's file comes through the real downloader, a piece every
            // 0.8 seconds with one dropped, so the progress ring can be seen and checked.
            guard ProcessInfo.processInfo.environment["DIBS_DEMO_SLOW"] == "1", made == url, let bytes = try? Data(contentsOf: made) else { return made }
            try? FileManager.default.removeItem(at: made)
            known = bytes.count
            chunk = max(1024, bytes.count / 8)
            get = Demo.slowRelay(bytes)
        } else {
            get = try liveGet(a, sub: sub)
        }
        #else
        get = try liveGet(a, sub: sub)
        #endif
        loading[url] = 0
        let task = Task { [weak self, known, chunk] in
            try await Download.run(to: url, size: known, resume: !a.live, chunk: chunk, get: get, progress: { got, size in
                Task { @MainActor in
                    guard let self, self.fetching[url] != nil, let size, size > 0 else { return }
                    self.loading[url] = min(1, Double(got) / Double(size))
                }
            })
            return url
        }
        fetching[url] = task
        defer {
            fetching[url] = nil
            loading[url] = nil
        }
        do { return try await task.value } catch { throw Self.words(error) }
    }

    // One piece of the file from the Mac, through the relay.
    private func liveGet(_ a: Attachment, sub: String) throws -> @Sendable (String) async throws -> Download.Answer {
        guard let link else { throw FileError.failed("Couldn't reach your Mac.") }
        let base = a.live ? "/api/link/\(a.id)?path=\(sub.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")" : "/api/file/\(a.id)"
        let join = base.contains("?") ? "&" : "?"
        return { range in
            do {
                let r = try await link.call("GET", base + join + "range=" + range)
                return Download.Answer(status: r.status, json: r.json)
            } catch let e as RelayError where e.code == .offline || e.code == .unpaired {
                // Asking again won't wake a Mac that's asleep, or pair this phone again.
                throw Download.Failure.said(e.code == .offline ? "Your Mac isn't connected, so it can't send this now."
                    : "Your Mac doesn't know this phone anymore. Pair again from the Mac.")
            }
        }
    }

    private static func words(_ e: Error) -> FileError {
        switch e {
        case Download.Failure.gone: .gone
        case Download.Failure.refused: .refused
        case Download.Failure.said(let s): .failed(s)
        case Download.Failure.lost: .failed("Lost the connection to your Mac partway. Tap again to pick up where it stopped.")
        case Download.Failure.short: .failed("The file came through incomplete, so it wasn't opened. Tap to try again.")
        case let e as FileError: e
        default: .failed("Couldn't save it on this phone: \(e.localizedDescription)")
        }
    }

    // Files new messages brought, fetched one at a time in the background so a tap opens them at
    // once. Not on Low Data Mode, and never twice at the same time.
    func prefetch() {
        guard !demo, prefetching == nil, link != nil, !Cellular.constrained, let threads else { return }
        let want = Download.worth(threads.threads, now: Date().timeIntervalSince1970 * 1000).filter { ready($0) == nil }
        guard !want.isEmpty else { return }
        prefetching = Task { [weak self] in
            for a in want {
                guard let self, !Task.isCancelled else { break }
                _ = try? await self.fetch(a)
            }
            self?.prefetching = nil
        }
    }

    // One level of a folder shared live.
    func folder(_ a: Attachment, path: String = "") async -> FolderListing? {
        #if DEBUG
        if demo { return Demo.folder(a, path: path) }
        #endif
        return await read(FolderListing.self, "/api/link/\(a.id)?path=\(path.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")", loud: true)
    }

    // Show on Mac: the Mac reveals it in Finder. A kept file by its id; a live link by its id and
    // the path under it ("" for the linked file or folder itself).
    func reveal(_ a: Attachment, sub: String = "") async -> Bool {
        a.live ? await post("/api/reveal", [("link", .string(a.id)), ("path", .string(sub))])
            : await post("/api/reveal", [("file", .string(a.id))])
    }
}
