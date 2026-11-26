import Foundation

// A conversation as Messages lays one out: texts from one side in a row are one run (the bubbles
// close together, the corner toward the speaker squared off between them), a time divider wherever
// a pause was long enough to start a new exchange, and the agent's progress posts between the
// texts at the moment it posted them, so the person reads what it did alongside what it said.
enum Timeline {
    // A pause this long starts a new exchange, under a time divider.
    static let pause: TimeInterval = 20 * 60
    // Posts older than the oldest text by more than this aren't part of the conversation.
    static let postsBefore: TimeInterval = 6 * 3600
    // Posts shown in a thread with no texts yet.
    static let postsAlone = 4

    enum Side: Hashable { case mine, theirs, middle }

    enum Entry: Identifiable, Hashable {
        case time(Date)
        // first/last: where in its run of one side's bubbles it sits.
        case text(ChatItem, first: Bool, last: Bool)
        case post(ProgressPost)

        var id: String {
            switch self {
            case .time(let d): "t\(d.timeIntervalSince1970)"
            case .text(let i, _, _): i.id
            case .post(let p): "p\(p.id)"
            }
        }
    }

    static func side(_ i: ChatItem) -> Side {
        switch i.kind {
        case .mine: .mine
        case .note, .ask: .theirs
        case .decided: .middle
        }
    }

    static func build(_ items: [ChatItem], posts: [ProgressPost]) -> [Entry] {
        let floor = items.first.map { $0.at - postsBefore * 1000 }
        let shownPosts = floor.map { f in posts.filter { $0.at >= f } } ?? Array(posts.sorted { $0.at > $1.at }.prefix(postsAlone))
        enum Raw { case text(ChatItem), post(ProgressPost)
            var at: Double { switch self { case .text(let i): i.at; case .post(let p): p.at } }
        }
        let all = (items.map(Raw.text) + shownPosts.map(Raw.post)).enumerated()
            .sorted { $0.element.at != $1.element.at ? $0.element.at < $1.element.at : $0.offset < $1.offset }
            .map(\.element)
        var out: [Entry] = []
        var lastAt: Double?
        for (n, r) in all.enumerated() {
            if lastAt.map({ (r.at - $0) / 1000 >= pause }) ?? true { out.append(.time(Date(ms: r.at))) }
            lastAt = r.at
            switch r {
            case .post(let p): out.append(.post(p))
            case .text(let i):
                // A run breaks at a divider, a post, or the other side.
                let sameAs: (Raw?) -> Bool = { o in
                    guard case .text(let j)? = o, side(j) == side(i), side(i) != .middle else { return false }
                    return abs(j.at - i.at) / 1000 < pause
                }
                let prev = n > 0 ? all[n - 1] : nil
                let next = n + 1 < all.count ? all[n + 1] : nil
                out.append(.text(i, first: !sameAs(prev), last: !sameAs(next)))
            }
        }
        return out
    }

    // One-tap answers to a yes or no question the agent asked in its own words ("Want me to add
    // those 5? Yes or no."), while the person hasn't answered since. Plain matching, no model:
    // only a question its last text ends on, phrased as one that takes a yes or a no.
    static func quickReplies(_ items: [ChatItem]) -> [String] {
        guard let last = items.last(where: { $0.kind != .decided }), last.kind == .note else { return [] }
        let t = last.text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if t.hasSuffix("yes or no?") || t.hasSuffix("yes or no.") || t.hasSuffix("yes or no") || t.hasSuffix("(yes/no)") || t.hasSuffix("y/n?") { return ["Yes", "No"] }
        // The last sentence is a question that opens the way yes or no questions do.
        guard t.hasSuffix("?") else { return [] }
        let sentence = t.dropLast().split(whereSeparator: { ".!?\n".contains($0) }).last.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        // "A or B?" isn't a yes or no question.
        if sentence.contains(" or ") { return [] }
        let openers = ["should i", "should we", "shall i", "shall we", "want me to", "do you want", "can i", "may i", "ok to", "okay to", "go ahead", "ready to", "is it ok", "is that ok", "sound good", "does that work", "good to go", "ship it", "proceed"]
        return openers.contains(where: { sentence.hasPrefix($0) || sentence.contains(", \($0)") }) ? ["Yes", "No"] : []
    }

    // "Today 12:05 PM", "Yesterday 9:10 PM", "Tue 9:10 PM", "Nov 12, 9:10 PM".
    static func divider(_ d: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let time = d.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(d, inSameDayAs: now) { return "Today \(time)" }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return "Yesterday \(time)" }
        if now.timeIntervalSince(d) < 6 * 86400 { return "\(d.formatted(.dateTime.weekday(.abbreviated))) \(time)" }
        return "\(d.formatted(.dateTime.month(.abbreviated).day())), \(time)"
    }
}
