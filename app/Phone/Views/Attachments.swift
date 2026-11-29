import Network
import QuickLook
import SwiftUI

// What agents send, in the conversation (4.2): pictures at their own shape with no bubble, a PDF's
// first page on its card, a CSV's first rows as a real table, a report's title and first lines,
// and files and folders on the Mac as one line each. Full screen is QuickLook, the reader or the grid.

extension Attachment {
    // A long message's body, opened in the reader like a report.
    static func text(_ title: String, body: String, id: String) -> Attachment {
        var a = Attachment(id: "text-\(id)", kind: .report, name: title)
        a.excerpt = body
        return a
    }

    var isText: Bool { id.hasPrefix("text-") }

    var icon: String {
        switch kind {
        case .image: "photo"
        case .video: "play.rectangle"
        case .pdf: "doc.richtext"
        case .csv: "tablecells"
        case .report: "doc.text"
        case .folder: "folder.fill"
        case .file:
            switch (name as NSString).pathExtension.lowercased() {
            case "swift", "js", "mjs", "ts", "py", "go", "rs", "json", "sh": "chevron.left.forwardslash.chevron.right"
            case "txt", "log": "doc.plaintext"
            case "zip": "doc.zipper"
            default: "doc"
            }
        }
    }
}

// Whether the phone is on cellular now: a big file asks first there.
@MainActor
enum Cellular {
    private static let monitor: NWPathMonitor = {
        let m = NWPathMonitor()
        m.start(queue: .main)
        return m
    }()

    static var now: Bool { monitor.currentPath.isExpensive }
    // Low Data Mode: nothing is fetched before it's asked for.
    static var constrained: Bool { monitor.currentPath.isConstrained }
}

// A download running for a file: a ring that fills as the pieces arrive, so a tap is never dead.
struct Fetching: View {
    let fraction: Double

    static func words(_ fraction: Double?) -> String? { fraction.map { "Downloading \(Int($0 * 100))%" } }

    var body: some View {
        ZStack {
            Circle().stroke(Palette.hairline, lineWidth: 3)
            Circle().trim(from: 0, to: max(0.04, fraction))
                .stroke(Palette.ink, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 22, height: 22)
        .animation(.linear(duration: 0.2), value: fraction)
        .accessibilityElement()
        .accessibilityLabel("Downloading, \(Int(fraction * 100)) percent")
    }
}

// One picture at its own shape; two to four in a two-column grid; more as four tiles, "+3" on the last.
struct PictureGrid: View {
    let items: [Attachment]
    let open: (Attachment) -> Void

    var body: some View {
        let (shown, more) = Layout.grid(items.count)
        if items.count == 1, let a = items.first {
            Button { open(a) } label: { Thumb(attachment: a, single: true) }
                .buttonStyle(.plain)
        } else {
            LazyVGrid(columns: [GridItem(.fixed(128), spacing: 4), GridItem(.fixed(128), spacing: 4)], alignment: .leading, spacing: 4) {
                ForEach(Array(items.prefix(shown).enumerated()), id: \.element.id) { i, a in
                    Button { open(a) } label: {
                        Thumb(attachment: a, single: false)
                            .overlay {
                                if more > 0 && i == shown - 1 {
                                    ZStack {
                                        Color.black.opacity(0.45)
                                        Text("+\(more)").font(Typeface.title.weight(.semibold)).foregroundStyle(.white)
                                    }
                                }
                            }
                            .clipShape(.rect(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
            .frame(width: 260, alignment: .leading)
        }
    }
}

// A picture from its thumbnail (made on the Mac at send) or, without one, the file itself.
private struct Thumb: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment
    let single: Bool
    @State private var image: UIImage?

    var body: some View {
        let size = image.map { Layout.picture(width: $0.size.width, height: $0.size.height) } ?? (260, 180)
        ZStack(alignment: .bottomTrailing) {
            Group {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    Palette.sunken.overlay {
                        if let f = store.progress(attachment) { Fetching(fraction: f) } else { ProgressView() }
                    }
                }
            }
            .frame(width: single ? size.0 : 128, height: single ? size.1 : 128, alignment: .top)
            .clipped()
            if attachment.kind == .video {
                ZStack {
                    Image(systemName: "play.fill").font(.title2).foregroundStyle(.white).shadow(radius: 4)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                if let s = attachment.seconds {
                    Text(FileWords.clock(s)).font(Typeface.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(.white)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(.black.opacity(0.55), in: Capsule())
                        .padding(6)
                }
            }
        }
        .frame(width: single ? size.0 : 128, height: single ? size.1 : 128)
        .clipShape(.rect(cornerRadius: single ? 16 : 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: single ? 16 : 10, style: .continuous).strokeBorder(Palette.hairline))
        .accessibilityLabel(attachment.kind == .video ? "Video, \(attachment.name)" : "Picture, \(attachment.name)")
        .accessibilityHint("Opens it full screen")
        .task(id: attachment.id) {
            if let d = attachment.thumb, let i = UIImage(data: d) { image = i; return }
            if attachment.kind == .image, let url = try? await store.fetch(attachment), let i = UIImage(contentsOfFile: url.path) { image = i }
        }
    }
}

// Everything that isn't a picture: a PDF, a CSV, a report, a file or a folder on the Mac.
struct AttachmentCard: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.openAttachment) private var open
    let attachment: Attachment
    @State private var asking = false

    var body: some View {
        Group {
            if attachment.gone || attachment.refused {
                unavailable
            } else {
                switch attachment.kind {
                case .pdf: Button { go() } label: { PDFCard(attachment: attachment) }.buttonStyle(.plain)
                case .csv: NavigationLink(value: Route.table(attachment)) { CSVCard(attachment: attachment) }.buttonStyle(.plain)
                case .report: NavigationLink(value: Route.reader(attachment)) { ReportCard(attachment: attachment) }.buttonStyle(.plain)
                case .folder: NavigationLink(value: Route.folder(attachment, "")) { FileLine(attachment: attachment) }.buttonStyle(.plain)
                default: Button { go() } label: { FileLine(attachment: attachment) }.buttonStyle(.plain)
                }
            }
        }
        .contextMenu {
            if let p = attachment.path { Button("Copy path", systemImage: "doc.on.doc") { UIPasteboard.general.string = p } }
            if store.level.canAct && !attachment.isText { Button("Show on Mac", systemImage: "macwindow") { Task { _ = await store.reveal(attachment) } } }
        }
        .confirmationDialog("Download \(FileWords.size(attachment.size) ?? "it")?", isPresented: $asking, titleVisibility: .visible) {
            Button("Download") { open(attachment) }
        } message: {
            Text("This phone is on cellular.")
        }
    }

    private func go() {
        if (attachment.size ?? 0) > FileWords.askOverCellular && Cellular.now { asking = true } else { open(attachment) }
    }

    private var unavailable: some View {
        HStack(spacing: 10) {
            Image(systemName: attachment.icon).foregroundStyle(Palette.ink3).frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(attachment.name).font(Typeface.callout).foregroundStyle(Palette.ink3).lineLimit(1)
                Text(attachment.refused ? "Can't send this file to the phone" : "Moved or deleted on the Mac")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
        }
        .padding(12)
        .frame(maxWidth: 260, alignment: .leading)
        .background(Palette.sunken.opacity(0.6), in: .rect(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

// A PDF: page 1 on top, then the red PDF mark, the name, "12 pages · 1.2 MB".
private struct PDFCard: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let d = attachment.thumb, let img = UIImage(data: d) {
                Image(uiImage: img).resizable().scaledToFill()
                    .frame(width: 260, height: 150, alignment: .top)
                    .clipped()
                Rectangle().fill(Palette.hairline).frame(height: 1)
            }
            HStack(spacing: 10) {
                Text("PDF").font(Typeface.label.weight(.bold)).foregroundStyle(.white)
                    .padding(.horizontal, 5).padding(.vertical, 3)
                    .background(Color(uiColor: Palette.rgb(0xD93025)), in: .rect(cornerRadius: 4))
                VStack(alignment: .leading, spacing: 1) {
                    Text(attachment.title ?? attachment.name).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                    Text(Fetching.words(store.progress(attachment)) ?? FileWords.card(attachment)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                        .contentTransition(.numericText())
                }
                Spacer(minLength: 0)
                if let f = store.progress(attachment) { Fetching(fraction: f) }
            }
            .padding(12)
        }
        .frame(width: 260, alignment: .leading)
        .card(radius: 14)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the PDF")
    }
}

// A CSV: its header and four rows, the first three columns, then "128 rows · 9 columns".
private struct CSVCard: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment
    @State private var rows: [[String]]?

    // A file this small is read for the card; a bigger one shows its name and size until opened.
    static let readUnder: Double = 256 * 1024

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "tablecells").foregroundStyle(Palette.working)
                Text(attachment.name).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
            }
            if let rows, !rows.isEmpty {
                Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 4) {
                    ForEach(Array(rows.prefix(5).enumerated()), id: \.offset) { i, r in
                        GridRow {
                            ForEach(0 ..< min(3, r.count), id: \.self) { c in
                                Text(r[c])
                                    .font(i == 0 ? Typeface.footnote.weight(.semibold) : CSV.numeric(r[c]) ? Typeface.footnote.monospacedDigit() : Typeface.footnote)
                                    .foregroundStyle(i == 0 ? Palette.ink2 : Palette.ink)
                                    .lineLimit(1)
                                    .frame(maxWidth: 80, alignment: CSV.numeric(r[c]) && i > 0 ? .trailing : .leading)
                            }
                        }
                        if i == 0 { Rectangle().fill(Palette.hairline).frame(height: 1).gridCellColumns(3) }
                    }
                }
            }
            Text(rows.map(CSV.shape) ?? FileWords.card(attachment)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
        }
        .padding(12)
        .frame(width: 260, alignment: .leading)
        .card(radius: 14)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the table")
        .task(id: attachment.id) {
            guard (attachment.size ?? 0) < Self.readUnder, let url = try? await store.fetch(attachment),
                  let text = try? String(contentsOf: url, encoding: .utf8) else { return }
            rows = CSV.rows(text)
        }
    }
}

// A report: its first heading as the title, two lines of it, "Report · 4 min read".
private struct ReportCard: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment
    @State private var text: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(attachment.title ?? text.flatMap(Markdown.title) ?? attachment.name)
                .font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(2)
            if let ex = attachment.excerpt ?? text.flatMap(Markdown.excerpt) {
                Text(ex).font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(2)
            }
            Text("Report" + (text.map { " · \(Markdown.minutes($0)) min read" } ?? "")).font(Typeface.footnote).foregroundStyle(Palette.ink3)
        }
        .padding(12)
        .frame(width: 260, alignment: .leading)
        .card(radius: 14)
        .overlay(alignment: .leading) { Capsule().fill(Palette.ink).frame(width: 3).padding(.vertical, 12).accessibilityHidden(true) }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the report")
        .task(id: attachment.id) {
            if let url = try? await store.fetch(attachment) { text = try? String(contentsOf: url, encoding: .utf8) }
        }
    }
}

// A file or folder on the Mac: its icon, its name, where it is, a green dot while the Mac answers.
private struct FileLine: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: attachment.icon).font(.body).foregroundStyle(attachment.kind == .folder ? Palette.yellowInk : Palette.ink2).frame(width: 22)
            VStack(alignment: .leading, spacing: 1) {
                Text(attachment.name).font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink).lineLimit(1)
                Text(Fetching.words(store.progress(attachment)) ?? [FileWords.shortPath(attachment.path), FileWords.card(attachment).nilIfEmpty].compactMap { $0 }.joined(separator: " · "))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3).lineLimit(1)
            }
            Spacer(minLength: 0)
            if let f = store.progress(attachment) { Fetching(fraction: f) }
            if attachment.live {
                Circle().fill(store.connection == .ready ? Palette.working : Palette.ink3.opacity(0.4)).frame(width: 7, height: 7)
                    .accessibilityLabel(store.connection == .ready ? "On the Mac now" : "The Mac isn't answering")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: 280, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.hairline))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

// MARK: Full screen

// QuickLook over a conversation's pictures and PDFs: a swipe moves between them, with share and markup.
struct QuickLook: UIViewControllerRepresentable {
    let urls: [URL]
    let start: Int
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UINavigationController {
        let ql = QLPreviewController()
        ql.dataSource = context.coordinator
        ql.currentPreviewItemIndex = start
        ql.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { _ in context.coordinator.done() })
        return UINavigationController(rootViewController: ql)
    }

    func updateUIViewController(_ vc: UINavigationController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(urls: urls, done: { dismiss() }) }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let urls: [URL]
        let done: () -> Void
        init(urls: [URL], done: @escaping () -> Void) { (self.urls, self.done) = (urls, done) }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { urls.count }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { urls[index] as NSURL }
    }
}

// A folder on the Mac, read-only, like the Files app: folders first, files with size and date.
struct FolderView: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment
    let path: String
    @State private var listing: FolderListing?
    @State private var failed = false
    @State private var look: Preview?

    var body: some View {
        List {
            if let listing {
                ForEach(listing.sorted) { e in
                    if e.isDir {
                        NavigationLink(value: Route.folder(attachment, e.path)) { entry(e) }
                    } else {
                        Button { Task { await open(e) } } label: { entry(e) }.buttonStyle(.plain)
                    }
                }
                if listing.more { Text("More files are in this folder than the phone lists.").font(Typeface.footnote).foregroundStyle(Palette.ink3) }
                if listing.entries.isEmpty { Text("Nothing in this folder.").foregroundStyle(Palette.ink2) }
            } else if failed {
                Text("Moved or deleted on the Mac").foregroundStyle(Palette.ink2)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .scrollContentBackground(.hidden)
        .backdrop()
        .navigationTitle(path.isEmpty ? attachment.name : (path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            listing = await store.folder(attachment, path: path)
            failed = listing == nil
        }
        .sheet(item: $look) { l in QuickLook(urls: l.urls, start: l.start).ignoresSafeArea() }
    }

    private func entry(_ e: FolderListing.Entry) -> some View {
        HStack(spacing: 12) {
            Image(systemName: e.isDir ? "folder.fill" : Attachment(id: e.path, kind: Attachment.kind(e.kind ?? "", name: e.name, mime: nil, isDir: false), name: e.name).icon)
                .foregroundStyle(e.isDir ? Palette.yellowInk : Palette.ink2).frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(e.name).font(Typeface.body).foregroundStyle(Palette.ink).lineLimit(1)
                if !e.isDir {
                    Text([FileWords.size(e.size), e.mtime.map { Date(ms: $0).formatted(date: .abbreviated, time: .shortened) }].compactMap { $0 }.joined(separator: " · "))
                        .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
            }
        }
        .contentShape(.rect)
    }

    private func open(_ e: FolderListing.Entry) async {
        do {
            let url = try await store.fetch(attachment, sub: e.path)
            look = Preview(urls: [url], start: 0)
        } catch {
            store.notice = error.localizedDescription
        }
    }
}

// A report in full: headings, lists, tables and code in the app's face, at a readable width.
struct ReaderView: View {
    @Environment(PhoneStore.self) private var store
    let attachment: Attachment
    @State private var text: String?
    @State private var url: URL?

    var body: some View {
        ScrollView {
            Group {
                if let text {
                    MarkdownBlocks(text: text)
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .padding(20)
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .backdrop()
        // A report that opens with its own heading doesn't need it again in the bar.
        .navigationTitle(text.flatMap(Markdown.title) != nil ? "Report" : attachment.title ?? attachment.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let url { ToolbarItem(placement: .topBarTrailing) { ShareLink(item: url) } }
            else if let text { ToolbarItem(placement: .topBarTrailing) { ShareLink(item: text) } }
        }
        .task {
            if attachment.isText { text = attachment.excerpt; return }
            do {
                let u = try await store.fetch(attachment)
                url = u
                text = (try? String(contentsOf: u, encoding: .utf8)) ?? ""
            } catch {
                text = error.localizedDescription
            }
        }
    }
}

// Markdown drawn block by block (Markdown.blocks), inline syntax by AttributedString.
struct MarkdownBlocks: View {
    let text: String
    var compact = false

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 14) {
            ForEach(Array(Markdown.blocks(text).enumerated()), id: \.offset) { _, b in block(b) }
        }
        .textSelection(.enabled)
    }

    private func inline(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }

    @ViewBuilder private func block(_ b: Markdown.Block) -> some View {
        switch b {
        case .heading(let level, let t):
            Text(inline(t))
                .font(level == 1 ? Typeface.title.weight(.semibold) : level == 2 ? Typeface.headline : Typeface.callout.weight(.semibold))
                .foregroundStyle(Palette.ink)
                .padding(.top, compact ? 0 : level == 1 ? 4 : 8)
        case .paragraph(let t):
            Text(inline(t)).font(compact ? Typeface.callout : Typeface.body).foregroundStyle(Palette.ink).lineSpacing(compact ? 1 : 3)
        case .list(let ordered, let items):
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(items.enumerated()), id: \.offset) { i, t in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(ordered ? "\(i + 1)." : "\u{2022}").font(Typeface.callout.monospacedDigit()).foregroundStyle(Palette.ink3)
                        Text(inline(t)).font(compact ? Typeface.callout : Typeface.body).foregroundStyle(Palette.ink)
                    }
                }
            }
        case .code(let c):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(c).font(.system(.footnote, design: .monospaced)).foregroundStyle(Palette.ink).padding(12)
            }
            .background(Palette.sunken, in: .rect(cornerRadius: 10, style: .continuous))
        case .quote(let t):
            Text(inline(t)).font(Typeface.callout).foregroundStyle(Palette.ink2)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Palette.hairline).frame(width: 3) }
        case .table(let header, let rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 6) {
                    GridRow { ForEach(Array(header.enumerated()), id: \.offset) { _, h in Text(inline(h)).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2) } }
                    Rectangle().fill(Palette.hairline).frame(height: 1).gridCellColumns(max(1, header.count))
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, r in
                        GridRow { ForEach(Array(r.enumerated()), id: \.offset) { _, c in Text(inline(c)).font(CSV.numeric(c) ? Typeface.footnote.monospacedDigit() : Typeface.footnote).foregroundStyle(Palette.ink) } }
                    }
                }
                .padding(12)
            }
            .card(radius: 10)
        case .rule:
            Rectangle().fill(Palette.hairline).frame(height: 1)
        }
    }
}

// A CSV in full: SwiftUI's Table on an iPad; on a phone, a grid that scrolls both ways under a
// header that stays put. QuickLook shows CSV as plain text, which is no use at nine columns.
struct TableView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.horizontalSizeClass) private var width
    let attachment: Attachment
    @State private var rows: [[String]]?
    @State private var url: URL?

    struct Row: Identifiable {
        var id: Int
        var cells: [String]
    }

    var body: some View {
        Group {
            if let rows, let header = rows.first {
                let body = rows.dropFirst().enumerated().map { Row(id: $0.offset, cells: $0.element) }
                if width == .regular {
                    Table(body) {
                        TableColumnForEach(Array(header.enumerated()), id: \.offset) { i, h in
                            TableColumn(h) { (r: Row) in
                                let c = i < r.cells.count ? r.cells[i] : ""
                                Text(c).font(CSV.numeric(c) ? Typeface.callout.monospacedDigit() : Typeface.callout)
                            }
                        }
                    }
                } else {
                    PhoneGrid(header: header, rows: body)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .backdrop()
        .navigationTitle(attachment.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let rows { ToolbarItem(placement: .status) { Text(CSV.shape(rows)).font(Typeface.footnote).foregroundStyle(Palette.ink2) } }
            if let url { ToolbarItem(placement: .topBarTrailing) { ShareLink(item: url) } }
        }
        .task {
            guard let u = try? await store.fetch(attachment), let text = try? String(contentsOf: u, encoding: .utf8) else { rows = []; return }
            url = u
            rows = CSV.rows(text)
        }
    }
}

private struct PhoneGrid: View {
    let header: [String]
    let rows: [TableView.Row]
    private let cell: CGFloat = 120

    var body: some View {
        ScrollView([.horizontal, .vertical]) {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                Section {
                    ForEach(rows) { r in
                        HStack(spacing: 0) {
                            ForEach(0 ..< header.count, id: \.self) { i in
                                let c = i < r.cells.count ? r.cells[i] : ""
                                Text(c).font(CSV.numeric(c) ? Typeface.footnote.monospacedDigit() : Typeface.footnote)
                                    .foregroundStyle(Palette.ink).lineLimit(2)
                                    .frame(width: cell, alignment: CSV.numeric(c) ? .trailing : .leading)
                                    .padding(.horizontal, 8).padding(.vertical, 8)
                            }
                        }
                        .background(r.id % 2 == 1 ? Palette.sunken.opacity(0.5) : Color.clear)
                    }
                } header: {
                    HStack(spacing: 0) {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, h in
                            Text(h).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2).lineLimit(1)
                                .frame(width: cell, alignment: .leading)
                                .padding(.horizontal, 8).padding(.vertical, 9)
                        }
                    }
                    .background(Palette.surface)
                    .overlay(alignment: .bottom) { Rectangle().fill(Palette.hairline).frame(height: 1) }
                }
            }
        }
    }
}
