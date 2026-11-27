import Foundation

// Files agents send, fetched from the Mac on tap: a file kept with its message (/api/file/<id>) or
// one shared live from a folder (/api/link/<id>?path=). Through the relay the bytes come as
// base64 in pieces, each saying where the next starts. Kept in Caches, where iOS may clear them.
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

    private struct Piece: Decodable {
        var data: String?
        var next: String?
    }

    static func cached(_ a: Attachment, sub: String = "") -> URL {
        let dir = URL.cachesDirectory.appending(path: "dibs-files", directoryHint: .isDirectory)
            .appending(path: String((a.id + sub).unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.prefix(80)), directoryHint: .isDirectory)
        let name = sub.isEmpty ? a.name : (sub as NSString).lastPathComponent
        return dir.appending(path: name.isEmpty ? "file" : name)
    }

    // The file on this phone, fetched first if it isn't here yet.
    func fetch(_ a: Attachment, sub: String = "") async throws -> URL {
        let url = Self.cached(a, sub: sub)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        #if DEBUG
        if demo, let made = Demo.file(a, sub: sub, to: url) { return made }
        #endif
        guard let link else { throw FileError.failed("Couldn't reach your Mac.") }
        let base = a.live ? "/api/link/\(a.id)?path=\(sub.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")" : "/api/file/\(a.id)"
        var bytes = Data()
        var range: String? = nil
        repeat {
            let path = range.map { base + (base.contains("?") ? "&" : "?") + "range=\($0)" } ?? base
            let r: Session.Answer
            do { r = try await link.call("GET", path) } catch {
                throw FileError.failed("Lost the connection to your Mac partway, so nothing was opened. Try again.")
            }
            if r.status == 404 { throw FileError.gone }
            if r.status == 403 { throw FileError.refused }
            guard r.status == 200 || r.status == 206, let p = try? JSONDecoder().decode(Piece.self, from: r.json) else {
                throw FileError.failed(Self.said(r.json) ?? "Your Mac couldn't send it (\(r.status)).")
            }
            bytes.append(Data(base64Encoded: p.data ?? "") ?? Data())
            range = p.next
        } while range != nil
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try bytes.write(to: url)
        return url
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
