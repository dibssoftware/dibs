import Foundation

// The Activity tab's rules: agents' tasks from their progress posts, the history the page's
// History view reads (GET /api/history), and the stats (GET /api/stats), put into sentences.
// Plain Swift, so the tests can check every line the screens show.
enum Activity {
    // The three windows the page offers (SPANS in src/web.mjs).
    enum Window: String, CaseIterable, Identifiable, Sendable {
        case day = "1d", week = "7d", month = "30d"
        var id: String { rawValue }
        var title: String {
            switch self {
            case .day: "24 hours"
            case .week: "7 days"
            case .month: "30 days"
            }
        }
    }

    // MARK: Progress

    // A task's state as a person reads it: late is doing past its ETA.
    enum TaskState: Sendable { case doing, late, blocked, done, expired }

    static func state(_ t: ProgressTask, now: Date) -> TaskState {
        switch t.state {
        case .done: .done
        case .expired: .expired
        case .blocked: .blocked
        case .doing: t.late(now: now) ? .late : .doing
        }
    }

    static func isOpen(_ t: ProgressTask) -> Bool { t.state == .doing || t.state == .blocked }

    // Every agent's tasks in one list: open ones first (late and blocked on top, since those
    // are the ones to look at), then finished ones; newest word first within each.
    static func tasks(_ posts: [ProgressPost], now: Date) -> (open: [ProgressTask], closed: [ProgressTask]) {
        let all = ProgressBoard.agents(posts, now: now).flatMap(\.tasks)
        let urgent: (ProgressTask) -> Bool = { [.late, .blocked].contains(state($0, now: now)) }
        let open = all.filter(isOpen).sorted { a, b in
            urgent(a) != urgent(b) ? urgent(a) : a.last > b.last
        }
        return (open, all.filter { !isOpen($0) }.sorted { $0.last > $1.last })
    }

    // "web-app on fix-login": where the work is, when the task's name doesn't already say it.
    static func place(_ t: ProgressTask) -> String? {
        let parts = [t.task == nil ? nil : t.project, t.branch].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " on ")
    }

    // MARK: History

    // GET /api/history: historyOf() in src/web.mjs. `since` is the window ("7d"), `from` when it starts.
    struct Past: Decodable, Sendable {
        var since: String
        var from: Double
        var until: Double
        var lines: [String]
        var resources: [String: History.Resource]
        var agents: [String: History.Agent]
        var changes: [Event]
        var events: [Event]

        enum CodingKeys: String, CodingKey { case since, from, until, lines, resources, agents, changes, events }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            since = c.lenient(.since) ?? ""
            from = c.lenient(.from) ?? 0
            until = c.lenient(.until) ?? 0
            lines = c.lenient(.lines) ?? []
            resources = c.lenient(.resources) ?? [:]
            agents = c.lenient(.agents) ?? [:]
            // One event this app can't read drops that line, not the whole history.
            let changes: [Lenient<Event>]? = c.lenient(.changes), events: [Lenient<Event>]? = c.lenient(.events)
            self.changes = (changes ?? []).compactMap(\.value)
            self.events = (events ?? []).compactMap(\.value)
        }
    }

    // One line of the event log, as /api/history sends it (newest first).
    struct Event: Decodable, Sendable, Hashable, Identifiable {
        var at: Double
        var kind: String
        var id_: Int?
        var res: [String]
        var who: String?
        var ms: Double?
        var code: Int?
        var purpose: String?
        var rule: String?
        var why: String?
        // On an override: what was done, by whom (byAgent says an agent), through which paired device.
        var act: String?
        var prio: String?
        var by: String?
        var byAgent: Bool?
        var via: String?
        var to: String?
        var reason: String?

        var id: String { "\(at)\u{0}\(kind)\u{0}\(id_ ?? -1)\u{0}\(act ?? "")" }
        var date: Date { Date(ms: at) }

        enum CodingKeys: String, CodingKey { case at, kind, id_ = "id", res, who, ms, code, purpose, rule, why, act, prio, by, byAgent, via, to, reason }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            at = try c.decode(Double.self, forKey: .at)
            kind = try c.decode(String.self, forKey: .kind)
            id_ = c.lenient(.id_)
            if let one: String = c.lenient(.res) { res = [one] } else { res = c.lenient(.res) ?? [] }
            who = c.lenient(.who)
            ms = c.lenient(.ms)
            code = c.lenient(.code)
            purpose = c.lenient(.purpose)
            rule = c.lenient(.rule)
            why = c.lenient(.why)
            act = c.lenient(.act)
            prio = c.lenient(.prio)
            by = c.lenient(.by)
            byAgent = c.lenient(.byAgent)
            via = c.lenient(.via)
            to = c.lenient(.to)
            reason = c.lenient(.reason)
        }
    }

    // How a line in the timeline reads, and how loud it is.
    enum Tone: Sendable { case started, worked, failed, waited, paused, plain }

    struct Line: Sendable, Hashable {
        var text: String
        var tone: Tone
    }

    // The event kinds worth a line; the rest (samples, cleanups, sizes) are dibs's bookkeeping.
    static let shownKinds: Set<String> = ["start", "end", "wait", "timeout", "left", "pause", "resume", "requeue"]

    // What an event was about: the run's purpose, else what it used ("Xcode builds").
    static func title(_ e: Event) -> String {
        if let p = e.purpose, !p.isEmpty { return p }
        return e.res.isEmpty ? "A job" : Jobs.resources(e.res)
    }

    // What happened to it, as the rest of the sentence under its title.
    static func line(_ e: Event) -> Line? {
        let took = e.ms.map { Span.short(ms: $0) }
        let why = e.why.map { ": \($0)" } ?? ""
        switch e.kind {
        case "start":
            return Line(text: (e.ms ?? 0) > 1000 ? "Started after waiting \(took!)" : "Started", tone: .started)
        case "end":
            let after = took.map { " after \($0)" } ?? ""
            guard let code = e.code else { return Line(text: "Let go\(after)", tone: .plain) }
            if code == 0 { return Line(text: "Finished\(took.map { " in \($0)" } ?? "")", tone: .worked) }
            // 130, 137 and 143: interrupted, killed or terminated, so stopped rather than failed.
            if [130, 137, 143].contains(code) { return Line(text: "Stopped\(after), exit \(code)", tone: .paused) }
            return Line(text: "Failed\(after), exit \(code)", tone: .failed)
        case "wait":
            return Line(text: "Got in line", tone: .waited)
        case "timeout":
            return Line(text: "Gave up waiting\((e.ms ?? 0) > 1000 ? " after \(took!)" : "")", tone: .failed)
        case "left":
            return Line(text: "Left the line\(why)", tone: .plain)
        case "pause":
            return Line(text: "Paused\(why)", tone: .paused)
        case "resume":
            return Line(text: "Went on\(took.map { " after a \($0) pause" } ?? "")", tone: .started)
        case "requeue":
            return Line(text: "Sent back in line\(e.why.map { ": used too much \($0)" } ?? "")", tone: .paused)
        default:
            return nil
        }
    }

    // A change someone made by hand, as a sentence: "You stopped web-app's #4211 from
    // iPhone: flaky", "ios-release set #4812 to urgent". The person is "You": they're the
    // one holding the phone. `name` turns a session name into how the phone shows it.
    static func change(_ e: Event, name: (String) -> String = { $0 }) -> String {
        let number = e.id_.map { "#\($0)" } ?? "a job"
        // Whose job, unless it's the changer's own.
        let job = e.who.flatMap { $0 == e.by || e.id_ == nil ? nil : "\(name($0))'s \(number)" } ?? number
        let did: String = switch e.act ?? "" {
        case "boost": "set \(job) to \(e.prio ?? "a new priority")"
        case "pause": "paused \(job)"
        case "resume": "resumed \(job)"
        case "stop": "stopped \(job)"
        case "cap": e.prio == "off" ? "took the cap off \(e.who.map(name) ?? "an agent")" : "capped \(e.who.map(name) ?? "an agent") at \(e.prio ?? "a priority")"
        case "tell": "messaged \(e.to.map(name) ?? "an agent")"
        case "answer": "answered a question"
        case "dismiss": "dismissed a question"
        case let other: "ran dibs \(other)"
        }
        let agent = e.byAgent == true || e.by == "agent"
        let subject = agent ? e.by.flatMap { $0 == "agent" || $0.isEmpty ? nil : name($0) } ?? "An agent" : "You"
        let device = !agent ? e.via.map { " from \($0)" } ?? "" : ""
        return "\(subject) \(did)\(device)\(e.reason.map { ": \($0)" } ?? "")"
    }

    struct Day: Sendable, Identifiable {
        var title: String
        var events: [Event]
        var id: String { title }
    }

    // The timeline in days, newest first: "Today", "Yesterday", then the weekday and date.
    static func days(_ events: [Event], now: Date, calendar: Calendar = .current) -> [Day] {
        var out: [Day] = []
        for e in events.sorted(by: { $0.at > $1.at }) {
            let title = dayTitle(e.date, now: now, calendar: calendar)
            if out.last?.title == title { out[out.count - 1].events.append(e) } else { out.append(Day(title: title, events: [e])) }
        }
        return out
    }

    static func dayTitle(_ d: Date, now: Date, calendar: Calendar = .current) -> String {
        if calendar.isDate(d, inSameDayAs: now) { return "Today" }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return "Yesterday" }
        return d.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
    }

    // The resources in the window, the most waited-on first. Every file lease is one row,
    // as the page and the Mac app show them.
    static func resources(_ h: Past) -> [(name: String, stats: History.Resource)] {
        let files = h.resources.filter { $0.key == "files" || $0.key.hasPrefix("files:") }.map(\.value)
        var rows = h.resources.filter { $0.key != "files" && !$0.key.hasPrefix("files:") }.map { (name: Plain.name($0.key), stats: $0.value) }
        if !files.isEmpty {
            rows.append((Plain.name("files"), History.Resource(
                busyMs: files.map(\.busyMs).reduce(0, +), waits: files.map(\.waits).reduce(0, +), waitMs: files.map(\.waitMs).reduce(0, +),
                p50WaitMs: nil, p90WaitMs: nil, peakQueue: files.compactMap(\.peakQueue).max(), timeouts: files.compactMap(\.timeouts).reduce(0, +))))
        }
        return rows.sorted { $0.stats.waitMs != $1.stats.waitMs ? $0.stats.waitMs > $1.stats.waitMs : $0.stats.busyMs > $1.stats.busyMs }
    }

    // A resource's window under its name: "14 waits, 42m in all. Usually 2m, 1 in 10 over 9m.
    // Up to 4 in line. Mostly 2 PM to 5 PM. 2 gave up."
    static func waitFacts(_ r: History.Resource) -> String {
        guard r.waits > 0 || r.waitMs > 0 else { return "Nobody had to wait." }
        var out = ["\(plural(r.waits, "wait")), \(Span.short(ms: r.waitMs)) in all."]
        if let p50 = r.p50WaitMs, let p90 = r.p90WaitMs, r.waits > 1 { out.append("Usually \(Span.short(ms: p50)), 1 in 10 over \(Span.short(ms: p90)).") }
        if let q = r.peakQueue, q > 1 { out.append("Up to \(q) in line.") }
        if let m = r.mostly, m.count == 2, m[1] > 0, m[1] < 24 { out.append("Mostly \(Format.hourName(m[0])) to \(Format.hourName(m[0] + m[1])).") }
        if let g = r.timeouts, g > 0 { out.append("\(g) gave up.") }
        return out.joined(separator: " ")
    }

    // Agents by how much of the window they used, holding or waiting; nameless events dropped.
    static func agents(_ h: Past) -> [(who: String, stats: History.Agent)] {
        h.agents.filter { $0.key != "null" && !$0.key.isEmpty && ($0.value.holdMs > 0 || $0.value.waitMs > 0) }
            .map { (who: $0.key, stats: $0.value) }
            .sorted { $0.stats.holdMs + $0.stats.waitMs > $1.stats.holdMs + $1.stats.waitMs }
    }

    // MARK: Stats

    // One hour of today: minutes jobs spent running in it and waiting for a turn. Jobs side
    // by side add up, so an hour can hold more than 60.
    struct Hour: Sendable, Hashable, Identifiable {
        var hour: Int
        var runMin: Double
        var waitMin: Double
        var id: Int { hour }
    }

    // Today's 24 hours from the stats' day-by-hour grid; nil when the grid has no row for today.
    static func today(_ s: Stats, now: Date, calendar: Calendar = .current) -> [Hour]? {
        guard let row = s.grid.last(where: { calendar.isDate(Date(ms: $0.day), inSameDayAs: now) }) else { return nil }
        return (0 ..< 24).map { h in
            Hour(hour: h, runMin: (row.run[safe: h] ?? 0) / 60_000, waitMin: (row.wait[safe: h] ?? 0) / 60_000)
        }
    }

    // "38 jobs, in use 14% of the time. Waited 12 times, usually 1m. 1 in 10 over 6m. 2 gave up."
    static func facts(_ r: Stats.ResourceStats) -> String {
        var out = ["\(plural(r.jobs, "job"))\(r.utilization.map { ", in use \(Stats.pct($0)) of the time" } ?? "")."]
        if let w = r.waited, w > 0 {
            out.append("Waited \(plural(w, "time")), usually \(Span.short(ms: r.feltMedian)).")
            if let p = r.p90Wait, p > 0 { out.append("1 in 10 over \(Span.short(ms: p)).") }
        } else {
            out.append("Never had to wait.")
        }
        if let g = r.gaveUp, g > 0 { out.append("\(g) gave up.") }
        return out.joined(separator: " ")
    }

    // An agent's row: "12 jobs. Ran 2h, waited 14m. 1 of 9 runs failed."
    static func facts(_ a: Stats.AgentStats) -> String {
        var out = ["\(plural(a.jobs, "job")). Ran \(Span.short(ms: a.runMs)), waited \(Span.short(ms: a.waitMs))."]
        if let runs = a.runs, runs > 0 {
            let failed = a.failed ?? Int(((a.failRate ?? 0) * Double(runs)).rounded())
            out.append(failed == 0 ? "No run failed." : "\(failed) of \(plural(runs, "run")) failed.")
        }
        if let p = a.posts, p > 0, a.jobs == 0 { out.append("\(plural(p, "progress post")).") }
        return out.joined(separator: " ")
    }

    // The agent's own screen, in sentences, as the page's agentDetail says it. Gave-ups and
    // ETAs are left out: the lead above it says those.
    static func detail(_ a: Stats.AgentStats) -> [String] {
        var out: [String] = []
        if let w = a.waited, w > 0 {
            out.append("\(w) of \(plural(a.jobs, "job")) had to wait, usually \(Span.short(ms: a.feltMedian))\(a.p90Wait.map { "; 1 in 10 waited over \(Span.short(ms: $0))" } ?? "").")
        } else if a.jobs > 0 {
            out.append("None of its jobs had to wait.")
        }
        if let m = a.peakMem, m > 0 { out.append("Its biggest run used \(String(format: "%.1f", m / 1_073_741_824)) GB of memory.") }
        if let b = a.blockedMs, b > 0 { out.append("It was blocked for \(Span.short(ms: b))\((a.blockedNow ?? 0) > 0 ? " and still is" : "").") }
        if let p = a.posts, p > 0 { out.append("\(plural(p, "progress post")), \(plural(a.tasksDone ?? 0, "task")) done.") }
        return out
    }

    // How an agent's runs ended, most common first: "exit 0", "exit 1", "no code".
    struct Ending: Sendable, Hashable, Identifiable {
        enum Kind: Sendable { case worked, stopped, failed }
        var code: String
        var count: Int
        var kind: Kind
        var id: String { code }
        var label: String { code == "none" ? "No code" : code == "0" ? "Worked" : "Exit \(code)" }
    }

    static func endings(_ a: Stats.AgentStats) -> [Ending] {
        (a.codes ?? [:]).map { code, n in
            let kind: Ending.Kind = code == "0" ? .worked : ["130", "137", "143", "none"].contains(code) ? .stopped : .failed
            return Ending(code: code, count: n, kind: kind)
        }
        .sorted { $0.count != $1.count ? $0.count > $1.count : $0.code < $1.code }
    }

    // The Mac's side of the window: "Load peaked at 9 around Tue 3 PM. Memory got down to 12% free. 4 pauses, 1 by hand."
    static func machine(_ m: Stats.MachineStats?) -> String? {
        guard let m else { return nil }
        var out: [String] = []
        if let h = m.loadHigh, let load = h.load {
            out.append("Load peaked at \(Int(load.rounded())) around \(Date(ms: h.at).formatted(.dateTime.weekday(.abbreviated).hour())).")
        }
        if let low = m.memLow?.memFree { out.append("Memory got down to \(Int(low.rounded()))% free.") }
        if let p = m.pauses, p > 0 { out.append("\(plural(p, "pause"))\((m.ownerPauses ?? 0) > 0 ? ", \(m.ownerPauses!) by hand" : "").") }
        return out.isEmpty ? nil : out.joined(separator: " ")
    }

    static func plural(_ n: Int, _ word: String) -> String { Stats.plural(n, word) }
}

private extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
