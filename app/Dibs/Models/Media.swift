import Foundation

// A file or a live link a message carries (dibs say --file, --report, --link). Two shapes are
// read: the engine's (an id to fetch by, kind image|pdf|csv|report|file|link, isDir on a link)
// and the clarity spec's draft (kind image|video|pdf|csv|markdown|file|folder, a path, counts
// and a thumbnail made on the Mac). Every field but the name may be missing.
struct Attachment: Decodable, Sendable, Hashable, Identifiable {
    enum Kind: String, Sendable, Hashable { case image, video, pdf, csv, report, file, folder }

    var id: String
    var kind: Kind
    var name: String
    // Where it sits on the Mac: a link's live path, or the file it was sent from.
    var path: String?
    var size: Double?
    var mime: String?
    // A live link to a file or folder on the Mac, read when opened (not a copy kept at send).
    var live: Bool
    var pages: Int?
    var rows: Int?
    var cols: Int?
    var seconds: Double?
    var items: Int?
    var title: String?
    var excerpt: String?
    // A small JPEG the Mac made at send, base64, so a list draws without fetching.
    var thumb: Data?
    // The Mac can't find it any more, or won't send it (outside the project, or secret-looking).
    var gone: Bool
    var refused: Bool

    enum CodingKeys: String, CodingKey {
        case id, kind, name, path, size, mime, isDir, pages, rows, cols, seconds, items, title, excerpt, thumb, gone, refused
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let raw: String = c.lenient(.kind) ?? "file"
        name = c.lenient(.name) ?? (c.lenient(.path) as String?).map { ($0 as NSString).lastPathComponent } ?? "file"
        mime = c.lenient(.mime)
        let isDir: Bool = c.lenient(.isDir) ?? false
        live = raw == "link" || raw == "folder" || isDir
        kind = Self.kind(raw, name: name, mime: mime, isDir: isDir)
        id = c.lenient(.id) ?? name
        path = c.lenient(.path)
        size = c.lenient(.size)
        pages = c.lenient(.pages)
        rows = c.lenient(.rows)
        cols = c.lenient(.cols)
        seconds = c.lenient(.seconds)
        items = c.lenient(.items)
        title = c.lenient(.title)
        excerpt = c.lenient(.excerpt)
        thumb = (c.lenient(.thumb) as String?).flatMap { Data(base64Encoded: $0) }
        gone = c.lenient(.gone) ?? false
        refused = c.lenient(.refused) ?? false
    }

    init(id: String, kind: Kind, name: String, path: String? = nil, size: Double? = nil, live: Bool = false) {
        (self.id, self.kind, self.name, self.path, self.size, self.live) = (id, kind, name, path, size, live)
        (gone, refused) = (false, false)
    }

    // The engine's kinds and the spec's, as one set. A link says what it points at by its name.
    static func kind(_ raw: String, name: String, mime: String?, isDir: Bool) -> Kind {
        if isDir || raw == "folder" { return .folder }
        switch raw {
        case "image": return .image
        case "video": return .video
        case "pdf": return .pdf
        case "csv": return .csv
        case "report", "markdown": return .report
        default: break
        }
        let ext = (name as NSString).pathExtension.lowercased()
        if mime?.hasPrefix("image/") == true || ["png", "jpg", "jpeg", "gif", "webp", "heic"].contains(ext) { return .image }
        if mime?.hasPrefix("video/") == true || ["mov", "mp4", "m4v"].contains(ext) { return .video }
        if ext == "pdf" { return .pdf }
        if ext == "csv" || ext == "tsv" { return .csv }
        if ext == "md" || ext == "markdown" { return .report }
        return .file
    }

    // Shown in the conversation as a picture, not a card.
    var visual: Bool { kind == .image || kind == .video }
}

// A question with choices, put to the person and other agents (dibs poll). Votes are counted
// as they come; the person's vote is under "person". Closing settles it.
struct Poll: Decodable, Sendable, Hashable {
    var id: String
    var question: String?
    var options: [String]
    var multi: Bool
    var votes: [String: [String]]
    var closed: Bool
    var closesAt: Double?
    // Who goes ahead once it closes (the asker, by its For), when the engine says.
    var decides: String?

    enum CodingKeys: String, CodingKey { case id, question, options, multi, votes, closed, closesAt, decides }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.lenient(.id) ?? ""
        question = c.lenient(.question)
        options = c.lenient(.options) ?? []
        multi = c.lenient(.multi) ?? false
        votes = c.lenient(.votes) ?? [:]
        closed = c.lenient(.closed) ?? false
        closesAt = c.lenient(.closesAt)
        decides = c.lenient(.decides)
    }

    init(id: String, question: String?, options: [String], multi: Bool = false, votes: [String: [String]] = [:], closed: Bool = false, closesAt: Double? = nil) {
        (self.id, self.question, self.options, self.multi, self.votes, self.closed, self.closesAt) = (id, question, options, multi, votes, closed, closesAt)
    }

    func count(_ option: String) -> Int { votes[option]?.count ?? 0 }
    var total: Int { options.reduce(0) { $0 + count($1) } }
    // What the person picked, in the poll's order.
    var mine: [String] { options.filter { votes[$0]?.contains("person") == true } }
    // The option with the most votes once closed; a tie goes to the one listed first.
    var winner: String? {
        guard total > 0 else { return nil }
        return options.max { count($0) < count($1) || (count($0) == count($1) && options.firstIndex(of: $0)! > options.firstIndex(of: $1)!) }
    }
}

// A folder shared live from the Mac, one level of it (GET /api/link/<id>?path=): folders first in
// the screen, each file with its size and date.
struct FolderListing: Decodable, Sendable, Hashable {
    struct Entry: Decodable, Sendable, Hashable, Identifiable {
        var name: String
        var path: String
        var isDir: Bool
        var size: Double?
        var mtime: Double?
        var kind: String?
        var id: String { path }

        enum CodingKeys: String, CodingKey { case name, path, isDir, size, mtime, kind }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(.name) ?? "?"
            path = c.lenient(.path) ?? name
            isDir = c.lenient(.isDir) ?? false
            size = c.lenient(.size)
            mtime = c.lenient(.mtime)
            kind = c.lenient(.kind)
        }

        init(name: String, path: String, isDir: Bool, size: Double? = nil, mtime: Double? = nil) {
            (self.name, self.path, self.isDir, self.size, self.mtime, self.kind) = (name, path, isDir, size, mtime, nil)
        }
    }

    var name: String
    var path: String
    var entries: [Entry]
    var more: Bool

    enum CodingKeys: String, CodingKey { case name, path, entries, more }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(.name) ?? ""
        path = c.lenient(.path) ?? ""
        entries = (c.lenient(.entries) as [Lenient<Entry>]?)?.compactMap(\.value) ?? []
        more = c.lenient(.more) ?? false
    }

    init(name: String, path: String, entries: [Entry]) { (self.name, self.path, self.entries, self.more) = (name, path, entries, false) }

    // Folders first, then files, each by name.
    var sorted: [Entry] {
        entries.sorted { ($0.isDir ? 0 : 1, $0.name.lowercased()) < ($1.isDir ? 0 : 1, $1.name.lowercased()) }
    }
}
