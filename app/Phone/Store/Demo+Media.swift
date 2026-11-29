#if DEBUG
import UIKit

// The demo's rich messages: pictures, a video's poster, a PDF, a CSV, a report and live files,
// made on the phone when they're opened (a real Mac sends them over the relay), and the agents'
// work as /api/agents would say it, so the screenshots show every kind.
extension Demo {
    // The agents' work as the engine reports it (spec 2.5).
    static func work(quiet: Bool) -> String {
        """
        {"now": \(nowMs), "agents": [
          {"to": "poker", "for": {"text": "Poker hand tracker", "from": "title"}, "state": "working",
           "helpers": ["poker/Explore#77ab20"],
           "now": {"text": "Parsing GG Poker hand histories", "from": "plan", "at": \(before(1))},
           "plan": {"done": 3, "total": 5, "from": "todo", "at": \(before(1)), "items": [
             {"text": "Write the PokerStars parser", "status": "done"},
             {"text": "Store hands in SQLite", "status": "done"},
             {"text": "Hand view with the parsed actions", "status": "done"},
             {"text": "Parse GG Poker files", "status": "in_progress"},
             {"text": "Ship the import to the app", "status": "pending"}]},
           "results": [{"text": "Tests pass, 212 of 212", "ok": true, "at": \(before(4)), "from": "run", "run": 4821},
                       {"text": "PokerStars parser handles 6-max and 9-max tables", "ok": true, "at": \(before(40)), "from": "post"}],
           "details": {"folder": "poker", "branch": "gg-import", "model": "Opus 5.5", "lastStep": "Editing parsers/gg.ts", "jobs": []}},
          {"to": "ios-release", "for": {"text": "Ship build 214 to the App Store", "from": "title"}, "state": "working",
           \(quiet ? "" : #""needs": [{"kind": "question", "id": "41", "text": "Sign in to App Store Connect in the Safari window on your Mac"}],"#)
           "now": {"text": "Archive build 214 for TestFlight", "from": "job", "at": \(before(6))},
           "results": [{"text": "Archive worked", "ok": true, "at": \(before(52)), "from": "run", "run": 4807},
                       {"text": "Found the crash: a nil image URL in the order history cell", "ok": true, "at": \(before(26)), "from": "message"}],
           "decisions": 0},
          {"to": "web-app", "for": {"text": "Split the sessions table for v3", "from": "title"}, "state": "ready",
           \(quiet ? "" : #""needs": [{"kind": "question", "id": "42", "text": "Pick how to move the old sessions"}],"#)
           "blocked": {"text": "Waiting for the simulator, 2nd in line", "from": "line", "since": \(before(2))},
           "results": [{"text": "2 of 380 tests fail: expired token login, and 1 more", "ok": false, "at": \(before(71)), "from": "run", "run": 4803}],
           "decisions": 1},
          {"to": "api-server", "for": {"text": "Faster search with the new index", "from": "title"}, "state": "ready",
           "results": [{"text": "Deploy to staging worked", "ok": true, "at": \(before(130)), "from": "run", "run": 4799}],
           "latest": {"text": "Production deploy is queued behind the iOS archive.", "at": \(before(15))}},
          {"to": "desktop-review", "for": {"text": "Review the v3 pricing copy", "from": "prompt"}, "state": "idle", "last": \(before(8)),
           \(quiet ? "" : #""needs": [{"kind": "ask", "text": "Keep the annual discount at 20%, or drop it to 15%?", "options": ["Keep 20%", "Drop to 15%"], "from": "wrapup"}],"#)
           "latest": {"text": "The pricing page copy is rewritten.", "at": \(before(8))}},
          {"to": "docs", "for": {"text": "Docs for API v3.2", "from": "title"}, "state": "ended",
           "latest": {"text": "The v3.2 docs are live.", "at": \(before(190))}}
         ],
         "items": [
          {"id": "w9", "title": "Write the GG Poker hand parser's tests", "state": "open", "from": "poker", "createdAt": \(before(11)),
           "context": "GG files put the timestamp in UTC and the seat numbers start at 0. The fixtures are in poker/fixtures/gg."}
         ]}
        """
    }

    static var nowMs: Int { Int(Date().timeIntervalSince1970 * 1000) }
    static func before(_ minutes: Double) -> Int { nowMs - Int(minutes * 60_000) }

    // A picture's thumbnail as the Mac would send it: a small JPEG, base64.
    static func thumb(_ name: String) -> String {
        image(name, size: CGSize(width: 390, height: 300)).jpegData(compressionQuality: 0.6)?.base64EncodedString() ?? ""
    }

    // What the demo's messages carry, by name, for the screens that open one at launch.
    static func attachment(_ name: String) -> Attachment? {
        let json = #"{"id": "\#(name)", "name": "\#(name)", "kind": "\#(kindOf(name))", "size": 48213, "path": "/Users/demo/poker/out/\#(name)"\#(name.contains(".") ? "" : #", "isDir": true, "items": 34"#)}"#
        return try? JSONDecoder().decode(Attachment.self, from: Data(json.utf8))
    }

    private static func kindOf(_ name: String) -> String {
        switch (name as NSString).pathExtension {
        case "csv": "csv"
        case "md": "report"
        case "pdf": "pdf"
        case "png", "jpg": "image"
        case "": "link"
        default: "file"
        }
    }

    // A file made here, as if fetched from the Mac.
    static func file(_ a: Attachment, sub: String, to url: URL) -> URL? {
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let name = sub.isEmpty ? a.name : (sub as NSString).lastPathComponent
        let ext = (name as NSString).pathExtension.lowercased()
        let data: Data?
        switch ext {
        case "png", "jpg", "jpeg", "mov", "mp4":
            data = image(name, size: CGSize(width: 1170, height: name.contains("wide") || ext == "mov" ? 760 : 2200)).pngData()
        case "pdf": data = pdf(name)
        case "csv": data = Data(csv.utf8)
        case "md": data = Data(report.utf8)
        default: data = Data("-- \(name)\nALTER TABLE sessions RENAME TO sessions_old;\nCREATE TABLE sessions_active (LIKE sessions_old);\n".utf8)
        }
        guard let data else { return nil }
        // A video in the demo opens as its poster frame: QuickLook shows a picture.
        let out = ["mov", "mp4"].contains(ext) ? url.deletingPathExtension().appendingPathExtension("png") : url
        try? data.write(to: out)
        return out
    }

    // The Mac's /api/file answers for `bytes`, slowly, the second piece dropped once, as a session
    // that cycles mid-transfer would.
    static func slowRelay(_ bytes: Data) -> @Sendable (String) async throws -> Download.Answer {
        let dropped = Dropped()
        return { range in
            try await Task.sleep(for: .milliseconds(800))
            let parts = range.split(separator: "-").compactMap { Int($0) }
            let start = parts.first ?? 0, end = min(bytes.count - 1, parts.count > 1 ? parts[1] : bytes.count - 1)
            if start > 0, await dropped.once() { throw URLError(.networkConnectionLost) }
            let json: [String: Any] = ["start": start, "end": end, "size": bytes.count, "data": bytes.subdata(in: start ..< end + 1).base64EncodedString()]
            return Download.Answer(status: start == 0 && end == bytes.count - 1 ? 200 : 206, json: try JSONSerialization.data(withJSONObject: json))
        }
    }

    private actor Dropped {
        private var done = false
        func once() -> Bool { defer { done = true }; return !done }
    }

    static func folder(_ a: Attachment, path: String) -> FolderListing {
        if path.isEmpty {
            return FolderListing(name: a.name, path: "", entries: [
                .init(name: "iphone-6.9", path: "iphone-6.9", isDir: true),
                .init(name: "ipad-13", path: "ipad-13", isDir: true),
                .init(name: "checkout-before.png", path: "checkout-before.png", isDir: false, size: 284_113, mtime: Double(before(14))),
                .init(name: "checkout-after.png", path: "checkout-after.png", isDir: false, size: 301_872, mtime: Double(before(13))),
                .init(name: "notes.md", path: "notes.md", isDir: false, size: 2_210, mtime: Double(before(40))),
            ])
        }
        return FolderListing(name: path, path: path, entries: (1 ... 6).map {
            .init(name: "home-\($0).png", path: "\(path)/home-\($0).png", isDir: false, size: Double(180_000 + $0 * 9_000), mtime: Double(before(20)))
        })
    }

    private static let titles = ["asc-sign-in": "Sign in to App Store Connect", "hand-view": "Hand 240118034", "checkout-flow": "Checkout",
                                 "release-notes": "Release notes, build 214", "checkout-before": "Checkout, before", "checkout-after": "Checkout, after"]

    // A made-up app screen: a bar, a title, a few cards, in a color that tells them apart.
    static func image(_ name: String, size: CGSize) -> UIImage {
        let hues: [UInt32] = [0x2F5BFF, 0x00A85A, 0xE0761A, 0x8A4DFF, 0x00B8F5, 0xD93025]
        let tint = Palette.rgb(Int(hues[abs(name.hashValue) % hues.count]))
        return UIGraphicsImageRenderer(size: size).image { ctx in
            UIColor(white: 0.97, alpha: 1).setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            tint.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: size.width, height: size.height * 0.16))
            let base = (name as NSString).deletingPathExtension.replacingOccurrences(of: "-wide", with: "")
            let title = titles[base] ?? (base.hasPrefix("iphone") || base.hasPrefix("ipad") || base.hasPrefix("home") ? "Shop" : base.replacingOccurrences(of: "-", with: " ").capitalized)
            (title as NSString).draw(at: CGPoint(x: size.width * 0.06, y: size.height * 0.2),
                                     withAttributes: [.font: UIFont.systemFont(ofSize: size.width * 0.07, weight: .bold), .foregroundColor: UIColor(white: 0.1, alpha: 1)])
            for i in 0 ..< 4 {
                let y = size.height * (0.34 + Double(i) * 0.15)
                UIColor.white.setFill()
                UIBezierPath(roundedRect: CGRect(x: size.width * 0.06, y: y, width: size.width * 0.88, height: size.height * 0.12), cornerRadius: size.width * 0.03).fill()
                tint.withAlphaComponent(0.25).setFill()
                UIBezierPath(roundedRect: CGRect(x: size.width * 0.1, y: y + size.height * 0.03, width: size.width * 0.12, height: size.height * 0.06), cornerRadius: 8).fill()
                UIColor(white: 0.85, alpha: 1).setFill()
                ctx.fill(CGRect(x: size.width * 0.27, y: y + size.height * 0.035, width: size.width * 0.5, height: size.height * 0.015))
                ctx.fill(CGRect(x: size.width * 0.27, y: y + size.height * 0.065, width: size.width * 0.32, height: size.height * 0.015))
            }
        }
    }

    private static func pdf(_ name: String) -> Data {
        let page = CGRect(x: 0, y: 0, width: 612, height: 792)
        return UIGraphicsPDFRenderer(bounds: page).pdfData { ctx in
            let lines = ["Release notes, build 214", "", "Fixed", "- Order history no longer crashes on orders without a photo.",
                         "- Checkout keeps the card form's tab order on iPad.", "", "New", "- Screenshots for all six device sizes.",
                         "- Faster search: p95 down from 840 ms to 310 ms."]
            for p in 0 ..< 3 {
                ctx.beginPage()
                for (i, l) in lines.enumerated() {
                    ((p == 0 ? l : "Page \(p + 1): \(l)") as NSString).draw(at: CGPoint(x: 54, y: 60 + i * 28), withAttributes: [.font: UIFont.systemFont(ofSize: i == 0 ? 24 : 14, weight: i == 0 || l == "Fixed" || l == "New" ? .bold : .regular)])
                }
            }
        }
    }

    static var csv: String {
        var rows = ["hand,date,table,seat,position,cards,result,pot,rake"]
        let cards = ["Ah Kd", "Qs Qh", "7c 6c", "Jd Ts", "As 5s", "9h 9d", "Kc Qc", "8s 7s"]
        let pos = ["BTN", "CO", "HJ", "UTG", "SB", "BB"]
        for i in 0 ..< 128 {
            let won = (i * 37 % 11) - 4
            rows.append("\(240_118_000 + i * 17),2026-11-25,Aquila VI,\(i % 6 + 1),\(pos[i % 6]),\(cards[i % cards.count]),\(won > 0 ? "+" : "")\(Double(won) * 1.25),\(Double(i % 9 + 2) * 3.5),\(String(format: "%.2f", Double(i % 9 + 2) * 0.17))")
        }
        return rows.joined(separator: "\n")
    }

    static var report: String {
        """
        # Edge cases in the PokerStars export

        I parsed 128 hands from last night's session. Five kinds of hand need care, and two of them broke the first parser.

        ## What broke

        1. **Run it twice**: the board prints twice and the pot splits. The parser now reads both boards.
        2. **Sitting out**: a seat with no cards still posts a blind. It counts as a player with no hand.

        ## Handled already

        - All-in for less than the big blind
        - Chopped pots on a tie
        - A player who disconnects mid-hand

        | Case | Hands | Fixed |
        |---|---|---|
        | Run it twice | 3 | yes |
        | Sitting out | 11 | yes |
        | Short all-in | 2 | yes |

        ```
        if (board.length === 2) pot = split(pot, board)
        ```

        > GG files put the timestamp in UTC. That's next.
        """
    }

    // The long message the reader opens: past Timeline.longBody characters.
    static var longBody: String {
        let para = "The new index splits each document into tokens by word and by prefix, so a search for \\\"sess\\\" matches \\\"sessions\\\" without a scan. Rebuilding it for 2.1 million documents took 14 minutes on staging and used 3.2 GB at its peak, which fits under the 6 GB the job asked for."
        return (["## What changed", para, "## How it was measured", para, "## What's left", para, "- Drop the old index once production has run a day on the new one.", "- Move the rebuild to the nightly window."]).joined(separator: "\\n\\n")
    }
}
#endif
