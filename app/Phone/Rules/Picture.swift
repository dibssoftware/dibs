import Foundation

// One agent and its work in plain words, the unit every screen shows (the clarity spec's 2.1):
// what it's for, what it needs from the person, what blocks it, what it's doing, its plan, what
// it finished, and its newest line. From /api/agents when the engine sends it; worked out from the
// threads, questions and board when it doesn't, never from a single tool call.
enum Picture {
    enum State: String, Hashable, Sendable {
        case working, ready, idle, ended

        // "listening" read as "it's listening to me"; Ready says what it means.
        var word: String {
            switch self {
            case .working: "Working"
            case .ready: "Ready"
            case .idle: "Idle"
            case .ended: "Ended"
            }
        }

        static func of(_ reach: Reach) -> State {
            switch reach {
            case .working, .command: .working
            case .listening: .ready
            case .idle: .idle
            case .ended: .ended
            }
        }

        static func of(_ raw: String?, fallback: State) -> State {
            switch raw {
            case "working", "command": .working
            case "ready", "listening": .ready
            case "idle": .idle
            case "ended": .ended
            default: fallback
            }
        }
    }

    // A Now older than this isn't now.
    static let nowFresh: TimeInterval = 30 * 60
    // Working this long with nothing to say: "No update for 20 min".
    static let quietAfter: TimeInterval = 20 * 60
    // A plan all done and this old is finished, not "5 of 5".
    static let planDoneAfter: TimeInterval = 3600
    // Results reach back a day, five at most.
    static let resultsFor: TimeInterval = 24 * 3600
    static let resultsShown = 5

    struct Latest: Hashable, Sendable {
        var text: String
        var mine: Bool
        var at: Double
    }

    struct Agent: Identifiable, Hashable, Sendable {
        var to: String
        var forText: String
        var state: State
        // The open question it's stopped on, by id, and what the person has to do.
        var needs: String?
        var needsQuestion: String?
        var blocked: String?
        var now: String?
        // A running job's countdown belongs on the bar only when Now is that job.
        var nowJob: Int?
        var plan: AgentWork.Plan?
        var results: [AgentWork.Result] = []
        var latest: Latest?
        var quietFor: TimeInterval?
        // Live helpers (subagents), by thread name.
        var helpers: [String] = []
        var unread = 0
        var last: Double = 0
        var decisions = 0
        // An open poll it asked: "Poll: closes in 40 min".
        var poll: String?
        var lastStep: String?
        var asked: String?
        var folder: String?
        var branch: String?
        var model: String?
        var parent: String?
        var id: String { to }
        var needsYou: Bool { needs != nil }
    }

    // What line 2 and line 3 of a row are, and how they read.
    enum Tone: Hashable, Sendable { case needs, blocked, plain, quiet, ok, failed }

    struct Line: Hashable, Sendable {
        var text: String
        var tone: Tone
        // What stays whole after the text when the line is cut: "3 of 5 · 2 helpers".
        var trail: String? = nil
        var full: String { [text, trail].compactMap { $0 }.joined(separator: " · ") }
    }

    // MARK: Building one

    static func of(_ t: AgentThread, work: AgentWork?, helpers: [AgentThread] = [], questions: [Question] = [],
                   board: PageBoard? = nil, now: Date = .now) -> Agent {
        let ms = now.timeIntervalSince1970 * 1000
        let state = State.of(work?.state, fallback: State.of(t.reach))
        var a = Agent(to: t.to, forText: forText(t, work: work), state: state)
        a.parent = work?.parent ?? (t.isSub ? t.agent : nil)
        a.helpers = work.map { w in w.helpers.isEmpty ? liveHelpers(helpers) : w.helpers } ?? liveHelpers(helpers)
        a.unread = work?.unread ?? (t.unread + helpers.reduce(0) { $0 + $1.unread })
        a.folder = work?.details?.folder ?? t.about?.project
        a.branch = work?.details?.branch ?? t.about?.branch
        a.model = work?.details?.model ?? t.about?.model
        // The last tool call moves here: never on a row or a strip.
        a.lastStep = work?.details?.lastStep ?? t.about?.now?.text
        a.asked = work?.details?.asked ?? t.about?.asked ?? t.about?.brief

        let mine = questions.filter { ($0.agent ?? $0.who) == t.to && $0.state == .open && $0.oneWay }
            .sorted { ($0.waiting ? 0 : 1, $0.asked) < ($1.waiting ? 0 : 1, $1.asked) }
        if let n = work?.needs.first, !n.text.isEmpty {
            a.needs = n.text
            a.needsQuestion = n.kind == "question" ? n.id : nil
        } else if let q = mine.first {
            a.needs = needsLine(q)
            a.needsQuestion = q.id
        }

        let jobs = Describe.myJobs(t, board: board)
        // The engine's word is final when it sent one: its null means nothing to say, not "guess".
        if let work {
            a.blocked = work.blocked.map(\.text).flatMap(nonEmpty)
            if let n = work.now, !n.text.isEmpty, n.from == "job" || n.at.map({ ms - $0 < nowFresh * 1000 }) ?? true {
                a.now = n.text
                if n.from == "job" { a.nowJob = jobs.first { !$0.waiting && $0.purpose == n.text }?.id }
            }
        } else {
            a.blocked = fallbackBlocked(t, jobs: jobs)
            (a.now, a.nowJob) = fallbackNow(t, jobs: jobs, now: now)
        }
        if state == .ended || state == .idle { (a.now, a.nowJob) = (nil, nil) }

        a.plan = shownPlan(work?.plan, now: now)
        let mineResults = work.map { $0.results } ?? fallbackResults(t, board: board)
        a.results = Array(mineResults.filter { ms - $0.at < resultsFor * 1000 }.sorted { $0.at > $1.at }.prefix(resultsShown))
        a.latest = work?.latest.flatMap { l in l.text.isEmpty ? nil : Latest(text: l.text, mine: false, at: l.at ?? t.last) } ?? latest(t)
        a.decisions = work?.decisions ?? 0
        a.poll = pollLine(t, now: now)

        let activity = [t.last, work?.now?.at, work?.latest?.at, a.results.first?.at, t.task?.at, t.about?.now?.at].compactMap { $0 }.max() ?? t.last
        a.last = work?.last ?? max(activity, helpers.map(\.last).max() ?? 0)
        if let q = work?.quiet, let m = Double(q.text), q.from == "minutes" {
            a.quietFor = m * 60
        } else if let since = work?.quiet?.since {
            a.quietFor = (ms - since) / 1000
        } else if work == nil, state == .working, a.now == nil, a.blocked == nil, a.needs == nil {
            let gone = (ms - activity) / 1000
            if gone >= quietAfter { a.quietFor = gone }
        }
        return a
    }

    static func forText(_ t: AgentThread, work: AgentWork?) -> String {
        if let f = work?.forText?.text, !f.isEmpty { return f }
        return Describe.headline(t) ?? (t.isSub ? AgentTree.ownName(t) : t.agent)
    }

    // "Sign in to App Store Connect in Safari on your Mac": what only the person can do, else the question.
    static func needsLine(_ q: Question) -> String {
        if let n = q.needsYou, !n.isEmpty { return n.prefix(1).uppercased() + n.dropFirst() }
        return q.text
    }

    static func liveHelpers(_ subs: [AgentThread]) -> [String] {
        subs.filter { $0.alive && $0.reach != .ended && $0.about?.finished != true }.map(\.to)
    }

    // Blocked, without the engine: a progress task that says so, then its own job waiting in line,
    // then its own job paused.
    static func fallbackBlocked(_ t: AgentThread, jobs: [PageBoard.Job]) -> String? {
        if let k = t.task, k.state == "blocked", !k.text.isEmpty { return k.text }
        if let w = jobs.first(where: \.waiting) { return Describe.line(w) }
        if let p = jobs.first(where: \.isPaused) {
            let why = p.paused.map { $0.replacingOccurrences(of: "paused ", with: "") } ?? "for now"
            return "Paused \(why)"
        }
        return nil
    }

    // Now, without the engine: the -m of the job it's running, else the task it's on if it posted
    // in the last half hour. Never its last tool call.
    static func fallbackNow(_ t: AgentThread, jobs: [PageBoard.Job], now: Date) -> (String?, Int?) {
        if let j = jobs.first(where: { !$0.waiting && !$0.isPaused && $0.auto != true }), let p = j.purpose, !p.isEmpty { return (p, j.id) }
        if let k = t.task, k.state != "done", k.state != "blocked", !k.text.isEmpty, now.timeIntervalSince(Date(ms: k.at)) < nowFresh {
            return (k.text, nil)
        }
        return (nil, nil)
    }

    static func shownPlan(_ p: AgentWork.Plan?, now: Date) -> AgentWork.Plan? {
        guard let p, p.total > 0, !p.finished else { return nil }
        if p.done >= p.total, let at = p.at, now.timeIntervalSince(Date(ms: at)) > planDoneAfter { return nil }
        return p
    }

    // Runs it finished today as sentences, messages it marked done, and a task it closed.
    static func fallbackResults(_ t: AgentThread, board: PageBoard?) -> [AgentWork.Result] {
        var out = (board?.recent ?? []).filter { Describe.mine(t, who: $0.who, label: nil) }.map { r in
            AgentWork.Result(text: Outcome.sentence(r), ok: r.code.map { $0 == 0 }, at: r.at, from: "run", run: r.id)
        }
        for m in t.messages where m.from == "agent" && m.badge == "done" {
            out.append(AgentWork.Result(text: m.summary ?? Outcome.firstSentence(m.text), ok: true, at: m.at, from: "message"))
        }
        if let k = t.task, k.done, !k.text.isEmpty { out.append(AgentWork.Result(text: k.text, ok: true, at: k.at, from: "post")) }
        return out
    }

    // Its newest line in the conversation, as one line: what the person said, or the agent's summary.
    static func latest(_ t: AgentThread) -> Latest? {
        let shown = t.messages.filter { m in
            !m.fromDibs && m.kind != "delivered" && m.kind != "notice" && !(m.fromPerson && m.by != nil) && m.badge != "doing"
        }
        guard let m = shown.last else { return nil }
        let text = m.summary ?? Outcome.firstSentence(m.text)
        return text.isEmpty ? nil : Latest(text: text, mine: m.fromPerson, at: m.at)
    }

    // An open poll it asked the person: "Poll: closes in 40 min".
    static func pollLine(_ t: AgentThread, now: Date) -> String? {
        guard let p = t.messages.last(where: { $0.poll != nil && $0.from == "agent" })?.poll, !p.closed, p.mine.isEmpty else { return nil }
        guard let end = p.closesAt.map({ Date(ms: $0) }), end > now else { return "Poll: waiting for votes" }
        return "Poll: closes in \(Span.of(end.timeIntervalSince(now)))"
    }

    // MARK: How a row reads (3.3)

    // Line 2: Needs you, else Blocked, else Now with its plan; else a poll, the quiet line, or for an
    // agent with nothing on, its newest line. " · 2 helpers" at the end while helpers run.
    static func line2(_ a: Agent) -> Line? {
        let helpers = a.helpers.isEmpty ? nil : "\(a.helpers.count) helper\(a.helpers.count == 1 ? "" : "s")"
        func trail(_ parts: String?...) -> String? { parts.compactMap { $0 }.joined(separator: " · ").nilIfBlank }
        if let n = a.needs { return Line(text: "Needs you: \(lower(n))", tone: .needs) }
        if let b = a.blocked { return Line(text: b, tone: .blocked, trail: helpers) }
        if let n = a.now { return Line(text: n, tone: .plain, trail: trail(a.plan.map(progress), helpers)) }
        if let p = a.poll { return Line(text: p, tone: .plain, trail: helpers) }
        if let q = a.quietFor { return Line(text: "No update for \(Span.of(q))", tone: .quiet, trail: helpers) }
        if let p = a.plan, a.state == .working { return Line(text: progress(p), tone: .plain, trail: helpers) }
        if let l = a.latest { return Line(text: (l.mine ? "You: " : "") + l.text, tone: .quiet, trail: helpers) }
        return helpers.map { Line(text: $0, tone: .quiet) }
    }

    // Line 3: its newest result, else its newest line. Hidden when it would say line 2 again.
    static func line3(_ a: Agent) -> Line? {
        let two = line2(a)
        var three: Line?
        if let r = a.results.first {
            three = Line(text: r.text, tone: r.ok == false ? .failed : .ok)
        } else if let l = a.latest {
            three = Line(text: (l.mine ? "You: " : "") + l.text, tone: .quiet)
        }
        guard let three else { return nil }
        if let two = two?.text, two.hasPrefix(three.text) || three.text.hasPrefix(two) { return nil }
        return three
    }

    // "3 of 5"; a finished plan says so.
    static func progress(_ p: AgentWork.Plan) -> String {
        p.done >= p.total ? "All \(p.total) done" : "\(p.done) of \(p.total)"
    }

    static func lower(_ s: String) -> String {
        guard let f = s.first, f.isUppercase, !(s.dropFirst().first?.isUppercase ?? false) else { return s }
        // "Sign in to App Store Connect" reads mid-sentence as "sign in"; "API down" keeps its capitals.
        return f.lowercased() + s.dropFirst()
    }

    // MARK: The Agents list (3.3)

    // One row per session (its main agent), its subagents folded in as helpers. Needs you first,
    // then the one that moved last. Ended sessions go under Earlier.
    static func list(_ threads: [AgentThread], desk: String? = nil, work: WorkList? = nil, questions: [Question] = [],
                     board: PageBoard? = nil, now: Date = .now) -> (now: [Agent], earlier: [Agent]) {
        var out: [Agent] = []
        for g in AgentTree.groups(threads, desk: desk) {
            guard let main = g.main ?? g.subs.first else { continue }
            if Chat.isDesk(main, desk) && main.messages.isEmpty { continue }
            let helpers = g.main == nil ? Array(g.subs.dropFirst()) : g.subs
            var a = of(main, work: work?.agent(main.to), helpers: helpers, questions: questions, board: board, now: now)
            // A helper's question still needs the person: it shows on its session's row.
            if a.needs == nil, let h = helpers.lazy.compactMap({ s in
                questions.first { ($0.agent ?? $0.who) == s.to && $0.state == .open && $0.oneWay }
            }).first {
                a.needs = needsLine(h)
                a.needsQuestion = h.id
            }
            out.append(a)
        }
        // A running session that has never said anything still shows, from the engine's list.
        let known = Set(threads.map(\.to))
        for w in work?.agents ?? [] where w.parent == nil && !known.contains(w.to) {
            let reach = ["working": "working", "ready": "listening", "idle": "idle", "ended": "ended"][w.state ?? ""] ?? "working"
            var t = AgentThread(agent: w.to, to: w.to, alive: w.state != "ended", working: nil, unread: w.unread ?? 0, last: w.last ?? 0, messages: [])
            t.reachRaw = reach
            out.append(of(t, work: w, questions: questions, board: board, now: now))
        }
        let sorted = out.sorted { ($0.needsYou ? 0 : 1, -$0.last) < ($1.needsYou ? 0 : 1, -$1.last) }
        return (sorted.filter { $0.state != .ended || $0.needsYou }, sorted.filter { $0.state == .ended && !$0.needsYou })
    }

    // Does an agent match what the person typed: what it's for, its name, its Now, its folder.
    static func matches(_ a: Agent, search: String) -> Bool {
        let s = search.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return true }
        return [a.forText, a.to, a.now, a.blocked, a.needs, a.folder, a.latest?.text].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(s) }
    }

    // The one working agent the bar above the tabs names, and how many others are working:
    // the one that moved last among those with a Now.
    static func lead(_ agents: [Agent]) -> (agent: Agent, others: Int)? {
        let working = agents.filter { $0.state == .working }
        guard let first = working.filter({ $0.now != nil }).max(by: { $0.last < $1.last }) else { return nil }
        return (first, working.count - 1)
    }
}

// What a finished run meant, in a sentence, when the engine hasn't said (spec 2.3's fallback):
// its -m, then worked or failed, then how long. Never the command.
enum Outcome {
    static func sentence(_ r: PageBoard.Recent) -> String {
        let what = r.auto == true || (r.purpose ?? "").isEmpty ? "\(Jobs.resources(r.res)) run" : r.purpose!
        let took = r.ms < 60_000 ? "under a minute" : Span.of(r.ms / 1000)
        switch r.code {
        case 0: return "\(what): worked in \(took)"
        case nil: return "\(what): ended after \(took)"
        default: return "\(what): failed after \(took)"
        }
    }

    // The first sentence of a text, for one line: up to its first period, question mark or line end.
    static func firstSentence(_ s: String) -> String {
        let line = s.split(whereSeparator: \.isNewline).first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        var end = line.endIndex
        var i = line.startIndex
        while i < line.endIndex {
            let c = line[i]
            let next = line.index(after: i)
            if ".!?".contains(c), next == line.endIndex || line[next] == " " {
                // "3.5" and "e.g." aren't the end of a sentence: the next word starts with a capital.
                let after = line[next...].drop { $0 == " " }
                if after.first.map({ $0.isUppercase || $0.isNumber }) ?? true { end = next; break }
            }
            i = next
        }
        return String(line[..<end])
    }
}

extension Picture {
    // What a message reaches, said while typing to an agent that won't see it soon.
    static func reachLine(_ r: Reach) -> String {
        switch r {
        case .listening: "Ready. It sees this in seconds."
        case .working, .command: "Working. It sees this at its next step."
        case .idle: "Idle. It sees this when it starts working again."
        case .ended: "Ended. It sees this only if it starts again."
        }
    }
}

private func nonEmpty(_ s: String) -> String? { s.isEmpty ? nil : s }

private extension String {
    var nilIfBlank: String? { isEmpty ? nil : self }
}
