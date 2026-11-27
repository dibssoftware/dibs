import Foundation

// Reading what agents send: a markdown report as blocks the reader draws (AttributedString only
// does inline syntax), and a CSV as rows the grid draws (QuickLook shows CSV as plain text).
enum Markdown {
    enum Block: Hashable {
        case heading(Int, String)
        case paragraph(String)
        case list(ordered: Bool, items: [String])
        case code(String)
        case quote(String)
        case table(header: [String], rows: [[String]])
        case rule
    }

    static func blocks(_ text: String) -> [Block] {
        var out: [Block] = []
        var para: [String] = []
        var list: (ordered: Bool, items: [String])?
        var code: [String]?
        var quote: [String] = []
        var table: [[String]] = []

        func flush() {
            if !para.isEmpty { out.append(.paragraph(para.joined(separator: " "))); para = [] }
            if let l = list { out.append(.list(ordered: l.ordered, items: l.items)); list = nil }
            if !quote.isEmpty { out.append(.quote(quote.joined(separator: " "))); quote = [] }
            if !table.isEmpty {
                // The second row of a markdown table is its |---|---| line.
                let rows = table.count > 1 && table[1].allSatisfy({ $0.allSatisfy { "-: ".contains($0) } }) ? Array(table.dropFirst(2)) : Array(table.dropFirst())
                out.append(.table(header: table[0], rows: rows))
                table = []
            }
        }

        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if var c = code {
                if line.hasPrefix("```") { out.append(.code(c.joined(separator: "\n"))); code = nil } else { c.append(raw); code = c }
                continue
            }
            if line.hasPrefix("```") { flush(); code = []; continue }
            if line.isEmpty { flush(); continue }
            if let h = heading(line) { flush(); out.append(.heading(h.0, h.1)); continue }
            if line == "---" || line == "***" || line == "___" { flush(); out.append(.rule); continue }
            if line.hasPrefix("|") {
                if table.isEmpty { flush() }
                table.append(cells(line))
                continue
            }
            if line.hasPrefix(">") {
                if quote.isEmpty { flush() }
                quote.append(String(line.dropFirst()).trimmingCharacters(in: .whitespaces))
                continue
            }
            if let item = bullet(line) {
                if list == nil || list?.ordered != item.ordered { flush(); list = (item.ordered, []) }
                list?.items.append(item.text)
                continue
            }
            // A line under a list item that isn't one carries on that item.
            if var l = list, !l.items.isEmpty, raw.hasPrefix(" ") {
                l.items[l.items.count - 1] += " " + line
                list = l
                continue
            }
            if list != nil || !quote.isEmpty || !table.isEmpty { flush() }
            para.append(line)
        }
        if let c = code { out.append(.code(c.joined(separator: "\n"))) }
        flush()
        return out
    }

    private static func heading(_ line: String) -> (Int, String)? {
        let hashes = line.prefix { $0 == "#" }.count
        guard (1 ... 6).contains(hashes), line.dropFirst(hashes).first == " " else { return nil }
        return (hashes, String(line.dropFirst(hashes + 1)).trimmingCharacters(in: .whitespaces))
    }

    private static func bullet(_ line: String) -> (ordered: Bool, text: String)? {
        for mark in ["- ", "* ", "+ "] where line.hasPrefix(mark) { return (false, String(line.dropFirst(2))) }
        let digits = line.prefix { $0.isNumber }
        if !digits.isEmpty, digits.count < 4 {
            let rest = line.dropFirst(digits.count)
            if rest.hasPrefix(". ") || rest.hasPrefix(") ") { return (true, String(rest.dropFirst(2))) }
        }
        return nil
    }

    private static func cells(_ line: String) -> [String] {
        var l = Substring(line)
        if l.hasPrefix("|") { l = l.dropFirst() }
        if l.hasSuffix("|") { l = l.dropLast() }
        return l.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    }

    // The report's title (its first heading), the first lines of its text, and how long it takes to read.
    static func title(_ text: String) -> String? {
        for b in blocks(text) { if case .heading(_, let t) = b { return t } }
        return nil
    }

    static func excerpt(_ text: String) -> String? {
        for b in blocks(text) { if case .paragraph(let p) = b { return p } }
        return nil
    }

    // At 220 words a minute, a minute at least: "Report · 4 min read".
    static func minutes(_ text: String) -> Int {
        max(1, Int((Double(text.split { $0.isWhitespace || $0.isNewline }.count) / 220).rounded()))
    }
}

enum CSV {
    // Rows of cells: commas (or tabs, for a .tsv), quoted cells with commas, quotes ("") and line
    // breaks inside. A blank last line is no row.
    static func rows(_ text: String, separator: Character? = nil) -> [[String]] {
        let sep = separator ?? (text.prefix(2000).contains("\t") && !text.prefix(2000).contains(",") ? "\t" : ",")
        var rows: [[String]] = []
        var row: [String] = []
        var cell = ""
        var quoted = false
        var chars = Array(text.replacingOccurrences(of: "\r\n", with: "\n"))
        if chars.first == "\u{FEFF}" { chars.removeFirst() }
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if quoted {
                if c == "\"" {
                    if i + 1 < chars.count, chars[i + 1] == "\"" { cell.append("\""); i += 1 } else { quoted = false }
                } else {
                    cell.append(c)
                }
            } else if c == "\"" && cell.isEmpty {
                quoted = true
            } else if c == sep {
                row.append(cell); cell = ""
            } else if c == "\n" {
                row.append(cell); cell = ""
                rows.append(row); row = []
            } else {
                cell.append(c)
            }
            i += 1
        }
        if !cell.isEmpty || !row.isEmpty { row.append(cell); rows.append(row) }
        return rows
    }

    // A cell that's a number, set in monospaced digits so the columns line up.
    static func numeric(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: "")
        guard !t.isEmpty else { return false }
        let core = t.trimmingCharacters(in: CharacterSet(charactersIn: "$%+-"))
        return !core.isEmpty && Double(core) != nil
    }

    // "128 rows · 9 columns", not counting the header.
    static func shape(_ rows: [[String]]) -> String {
        let n = max(0, rows.count - 1), cols = rows.map(\.count).max() ?? 0
        return "\(n) row\(n == 1 ? "" : "s") · \(cols) column\(cols == 1 ? "" : "s")"
    }
}

// Sizes and lengths as the cards say them: "1.2 MB", "0:14", "12 pages · 1.2 MB".
enum FileWords {
    static func size(_ bytes: Double?) -> String? {
        guard let b = bytes, b > 0 else { return nil }
        if b < 1024 * 1024 { return "\(max(1, Int((b / 1024).rounded()))) KB" }
        if b < 1024 * 1024 * 1024 { return String(format: "%.1f MB", b / 1024 / 1024) }
        return String(format: "%.1f GB", b / 1024 / 1024 / 1024)
    }

    static func clock(_ seconds: Double) -> String {
        let s = Int(seconds.rounded())
        return "\(s / 60):" + String(format: "%02d", s % 60)
    }

    static func card(_ a: Attachment) -> String {
        var parts: [String] = []
        switch a.kind {
        case .pdf: if let p = a.pages { parts.append("\(p) page\(p == 1 ? "" : "s")") }
        case .csv: if let r = a.rows { parts.append("\(r) rows" + (a.cols.map { " · \($0) columns" } ?? "")) }
        case .folder: if let n = a.items { parts.append("\(n) item\(n == 1 ? "" : "s")") }
        default: break
        }
        if a.kind != .folder, let s = size(a.size) { parts.append(s) }
        return parts.joined(separator: " · ")
    }

    // "~/poker/src" for a path under the person's home folder on the Mac.
    static func shortPath(_ path: String?) -> String? {
        guard let path else { return nil }
        let dir = (path as NSString).deletingLastPathComponent
        let parts = dir.split(separator: "/")
        if parts.count >= 2, parts[0] == "Users" { return "~/" + parts.dropFirst(2).joined(separator: "/") }
        return dir
    }

    // Over this on cellular, the phone asks before fetching.
    static let askOverCellular: Double = 50 * 1024 * 1024
}
