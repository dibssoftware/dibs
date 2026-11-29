import Foundation

// A conversation as Messages lays one out, with each kind of row looking like nothing else (3.4):
// texts from one side in a row are one run, a time divider wherever a pause was long enough to
// start a new exchange, and between the texts the agent's work as one folded line (its `doing`
// messages and progress posts), its finished runs as sentences, its decisions, and what it said
// to or heard from other agents. A post that says it's blocked never folds: it stands alone.
enum Timeline {
    // A pause this long starts a new exchange, under a time divider.
    static let pause: TimeInterval = 20 * 60
    // Posts older than the oldest text by more than this aren't part of the conversation.
    static let postsBefore: TimeInterval = 6 * 3600
    // Posts shown in a thread with no texts yet.
    static let postsAlone = 4
    // A body longer than this opens the reader instead of expanding in place.
    static let longBody = 1500
    // A message folds only past this many lines, and folded still shows this many, so the reader
    // knows what it is (TestFlight, build 15: a short reply showed as one line and a More).
    static let foldOver = 25
    static let foldShows = 10
    // Characters on one line of a bubble at the default text size: lines are counted, not laid out.
    static let lineChars = 36

    enum Side: Hashable { case mine, theirs, middle }

    // One step of the agent's work inside a folded line.
    struct Step: Hashable {
        var text: String
        var at: Double
        var task: String?
    }

    struct Log: Hashable {
        var steps: [Step]
        var id: String { "log\(steps.first?.at ?? 0)" }
        // "3 updates · Archived build 214": how many, and the newest in the agent's words.
        var line: String {
            let newest = steps.last?.text ?? ""
            return steps.count == 1 ? newest : "\(steps.count) updates · \(newest)"
        }
    }

    // A run that ended, as its outcome: "Tests pass, 212 of 212 · 2 min".
    struct Run: Hashable {
        var id: Int
        var text: String
        var ok: Bool?
        var at: Double
        var took: String?
    }

    enum Entry: Identifiable, Hashable {
        case time(Date)
        // first/last: where in its run of one side's bubbles it sits.
        case text(ChatItem, first: Bool, last: Bool)
        case log(Log)
        case blocked(ProgressPost)
        case run(Run)
        case decided(ChatItem)
        // To another agent (out) or from one.
        case between(StreamItem, out: Bool)

        var id: String {
            switch self {
            case .time(let d): "t\(d.timeIntervalSince1970)"
            case .text(let i, _, _): i.id
            case .log(let l): l.id
            case .blocked(let p): "b\(p.id)"
            case .run(let r): "r\(r.id)"
            case .decided(let i): "d\(i.id)"
            case .between(let s, _): "x\(s.id)"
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

    // A `doing` message folds into the work line; everything else the agent says is a bubble.
    static func folds(_ i: ChatItem) -> Bool { i.kind == .note && i.badge == "doing" && i.attachments.isEmpty && i.poll == nil && i.options.isEmpty }

    private enum Raw {
        case text(ChatItem), post(ProgressPost), run(Run), between(StreamItem, Bool)
        var at: Double {
            switch self {
            case .text(let i): i.at
            case .post(let p): p.at
            case .run(let r): r.at
            case .between(let s, _): s.at
            }
        }
        var step: Step? {
            switch self {
            case .text(let i) where Timeline.folds(i): Step(text: i.summary ?? i.text, at: i.at)
            case .post(let p) where p.state != "blocked": Step(text: p.text, at: p.at, task: p.task)
            default: nil
            }
        }
    }

    static func build(_ items: [ChatItem], posts: [ProgressPost], runs: [Run] = [], between: [(StreamItem, Bool)] = []) -> [Entry] {
        let floor = items.first.map { $0.at - postsBefore * 1000 }
        let shownPosts = floor.map { f in posts.filter { $0.at >= f } } ?? Array(posts.sorted { $0.at > $1.at }.prefix(postsAlone))
        let shownRuns = floor.map { f in runs.filter { $0.at >= f } } ?? runs
        let all = (items.map(Raw.text) + shownPosts.map(Raw.post) + shownRuns.map(Raw.run) + between.map { Raw.between($0.0, $0.1) }).enumerated()
            .sorted { $0.element.at != $1.element.at ? $0.element.at < $1.element.at : $0.offset < $1.offset }
            .map(\.element)
        var out: [Entry] = []
        var lastAt: Double?
        for (n, r) in all.enumerated() {
            if lastAt.map({ (r.at - $0) / 1000 >= pause }) ?? true { out.append(.time(Date(ms: r.at))) }
            lastAt = r.at
            if let step = r.step {
                // Steps in a row are one line; a divider or anything else between them starts a new one.
                if case .log(var l)? = out.last {
                    l.steps.append(step)
                    out[out.count - 1] = .log(l)
                } else {
                    out.append(.log(Log(steps: [step])))
                }
                continue
            }
            switch r {
            case .post(let p): out.append(.blocked(p))
            case .run(let run): out.append(.run(run))
            case .between(let s, let o): out.append(.between(s, out: o))
            case .text(let i):
                if i.kind == .decided { out.append(.decided(i)); continue }
                // A run of bubbles breaks at a divider, the work line, a run, or the other side.
                let sameAs: (Raw?) -> Bool = { o in
                    guard case .text(let j)? = o, !folds(j), side(j) == side(i), side(i) != .middle else { return false }
                    return abs(j.at - i.at) / 1000 < pause
                }
                let prev = n > 0 ? all[n - 1] : nil
                let next = n + 1 < all.count ? all[n + 1] : nil
                out.append(.text(i, first: !sameAs(prev), last: !sameAs(next)))
            }
        }
        return out
    }

    // The runs of this agent that ended today, as the conversation shows them: the engine's
    // sentence when it sent one, else the plain fallback.
    static func runs(_ recent: [PageBoard.Recent], results: [AgentWork.Result]) -> [Run] {
        recent.map { r in
            let said = results.first { $0.run == r.id }?.text
            let took = r.ms < 60_000 ? "\(max(1, Int(r.ms / 1000)))s" : Span.of(r.ms / 1000)
            return Run(id: r.id, text: said ?? Outcome.sentence(r), ok: r.code.map { $0 == 0 }, at: r.at, took: said == nil ? nil : took)
        }
    }

    // What the person picked from a message's options, once they have: a later message of theirs
    // that says it answers this one, or whose words are one of the options.
    static func answered(_ item: ChatItem, in items: [ChatItem]) -> String? {
        guard !item.options.isEmpty else { return nil }
        let later = items.filter { $0.kind == .mine && $0.at >= item.at }
        if let tied = later.first(where: { $0.answersMessage != nil && $0.answersMessage == item.messageId }) { return tied.answerOption ?? tied.text }
        let lower = item.options.map { $0.lowercased() }
        for m in later {
            if let o = m.answerOption, lower.contains(o.lowercased()) { return o }
            let t = m.text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if let i = lower.firstIndex(of: t) { return item.options[i] }
        }
        return nil
    }

    // The agent's messages the person hasn't seen yet, by message id: what the phone marks seen
    // once each has been on screen a second with the app in front.
    static func unseen(_ items: [ChatItem]) -> [String] {
        items.filter { $0.kind != .mine && !$0.seen }.compactMap(\.messageId)
    }

    // One-tap answers to a yes or no question the agent asked in its own words ("Want me to add
    // those 5? Yes or no."), while the person hasn't answered since. Plain matching, no model:
    // only a question its last text ends on, phrased as one that takes a yes or a no. A message
    // that came with its own options has those under it instead.
    static func quickReplies(_ items: [ChatItem]) -> [String] {
        guard let last = items.last(where: { $0.kind != .decided && !folds($0) }), last.kind == .note, last.options.isEmpty, last.poll == nil else { return [] }
        return yesNo(last.text) ? ["Yes", "No"] : []
    }

    // The question one-tap answers answer, for the line right above the buttons: they never show
    // without it (TestFlight, build 15: "yes and no I don't see a question"). id is the message's,
    // to scroll to it.
    struct Asked: Hashable {
        var id: String
        var line: String
    }

    static func asked(_ items: [ChatItem]) -> Asked? {
        guard !quickReplies(items).isEmpty, let last = items.last(where: { $0.kind != .decided && !folds($0) }) else { return nil }
        return Asked(id: last.id, line: question(last.text))
    }

    // The question a text ends on: its last sentence, the one before it too when the last is only
    // a "Yes or no?" tag or too short to stand alone ("Ship it?").
    static func question(_ text: String) -> String {
        let plain = text.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
        var sentences: [String] = []
        var cur = ""
        for (i, c) in zip(plain.indices, plain) {
            cur.append(c)
            let next = plain.index(after: i)
            let ends = c == "\n" || (".!?".contains(c) && (next == plain.endIndex || plain[next].isWhitespace))
            if ends {
                let t = cur.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { sentences.append(t) }
                cur = ""
            }
        }
        let rest = cur.trimmingCharacters(in: .whitespacesAndNewlines)
        if !rest.isEmpty { sentences.append(rest) }
        guard var line = sentences.popLast() else { return text }
        let tags = ["yes or no?", "yes or no.", "yes or no", "(yes/no)", "y/n?"]
        if tags.contains(line.lowercased()), let before = sentences.popLast() { line = before }
        if line.count < 24, let before = sentences.last, !before.hasSuffix(":") { line = before + " " + line }
        return line
    }

    // How many lines a text takes in a bubble, near enough.
    static func lines(_ text: String) -> Int {
        text.split(separator: "\n", omittingEmptySubsequences: false).reduce(0) { $0 + max(1, ($1.count + lineChars - 1) / lineChars) }
    }

    // The start of a long body to show folded, whole lines up to foldShows with the summary, at
    // least 8 of the body's; nil when the message is short enough to show whole.
    static func folded(_ summary: String, body: String) -> String? {
        guard lines(summary) + lines(body) > foldOver else { return nil }
        let budget = max(8, foldShows - lines(summary))
        var out: [String] = []
        var used = 0
        for l in body.split(separator: "\n", omittingEmptySubsequences: false) {
            let n = max(1, (l.count + lineChars - 1) / lineChars)
            if used + n > budget {
                // The paragraph that runs past the budget is cut at a word, so a heading followed by
                // a long paragraph still shows some of the paragraph.
                if budget - used >= 2 {
                    let cut = l.prefix((budget - used) * lineChars)
                    out.append(String(cut.lastIndex(of: " ").map { cut[..<$0] } ?? cut) + "...")
                }
                break
            }
            out.append(String(l))
            used += n
        }
        while out.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { out.removeLast() }
        // A code block cut open would swallow the rest as code.
        if out.filter({ $0.trimmingCharacters(in: .whitespaces).hasPrefix("```") }).count % 2 == 1 { out.append("```") }
        return out.joined(separator: "\n")
    }

    // Whether a text ends on a question that takes a yes or a no: "Yes or no?", or a last sentence
    // that opens the way those do ("Want me to add those 5?"). "A or B?" isn't one.
    static func yesNo(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if t.hasSuffix("yes or no?") || t.hasSuffix("yes or no.") || t.hasSuffix("yes or no") || t.hasSuffix("(yes/no)") || t.hasSuffix("y/n?") { return true }
        guard t.hasSuffix("?") else { return false }
        let sentence = t.dropLast().split(whereSeparator: { ".!?\n".contains($0) }).last.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        if sentence.contains(" or ") { return false }
        let openers = ["should i", "should we", "shall i", "shall we", "want me to", "do you want", "can i", "may i", "ok to", "okay to", "go ahead", "ready to", "is it ok", "is that ok", "sound good", "does that work", "good to go", "ship it", "proceed"]
        return openers.contains(where: { sentence.hasPrefix($0) || sentence.contains(", \($0)") })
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
