import Foundation

// What the Jobs screen lists and offers, from the page's board. Plain functions, so the
// tests can feed them JSON.
enum Jobs {
    // Running jobs, longest running first, then paused ones; the line is apart, next first.
    // Runs only: a file lock is an agent editing, not a job (the Jobs tab lists those apart).
    static func running(_ b: PageBoard?) -> [PageBoard.Job] {
        (b?.jobs ?? []).filter { !$0.waiting && !isLock($0) }.sorted { ($0.isPaused ? 1 : 0, $0.started ?? 0) < ($1.isPaused ? 1 : 0, $1.started ?? 0) }
    }

    static func waiting(_ b: PageBoard?) -> [PageBoard.Job] {
        (b?.jobs ?? []).filter { $0.waiting && !isLock($0) }.sorted { ($0.place ?? .max, $0.queued ?? 0) < ($1.place ?? .max, $1.queued ?? 0) }
    }

    // What dibs later will start, soonest first. A run scheduled again and again (a nightly
    // sweep) is one row: its next time, and how many more are booked after it.
    struct Upcoming: Hashable, Identifiable {
        var next: PageBoard.Later
        var more: Int
        var id: String { next.id }
    }

    static func upcoming(_ b: PageBoard?) -> [Upcoming] {
        let open = (b?.later ?? []).filter { $0.state == "scheduled" || $0.state == "waiting" }.sorted { ($0.at ?? .infinity) < ($1.at ?? .infinity) }
        var out: [Upcoming] = []
        for l in open {
            if let i = out.firstIndex(where: { $0.next.who == l.who && $0.next.purpose == l.purpose && $0.next.res == l.res }) { out[i].more += 1 }
            else { out.append(Upcoming(next: l, more: 0)) }
        }
        return out
    }

    // "Done in 4m", "Failed after 12s (exit 3)", "Ended after 2m" when no code came back.
    static func ended(_ r: PageBoard.Recent) -> String {
        let took = r.ms < 60_000 ? "\(max(1, Int(r.ms / 1000)))s" : AgentAbout.span(r.ms / 1000)
        return switch r.code {
        case 0: "Done in \(took)"
        case let c?: "Failed after \(took) (exit \(c))"
        case nil: "Ended after \(took)"
        }
    }

    // "Xcode builds and the simulator", in the words the Mac app uses.
    static func resources(_ res: [String]) -> String {
        let names = res.map { Plain.name($0) }
        return names.count <= 1 ? names.first ?? "Nothing" : names.dropLast().joined(separator: ", ") + " and " + names.last!
    }

    // A hold on every new job: the headline says until when; the detail who and why.
    static func haltLine(_ h: PageBoard.Halt) -> String {
        "New jobs are on hold " + (h.until.map { "until \(Date(ms: $0).formatted(date: .omitted, time: .shortened))" } ?? "until it's lifted")
    }

    // canLift: this phone can lift it itself, so the banner offers that instead of the command.
    static func haltDetail(_ h: PageBoard.Halt, canLift: Bool = false) -> String {
        let who = h.by.map { $0.hasPrefix("the person") ? "you" : $0 } ?? "you"
        let why = h.reason.map { ": \($0)" } ?? ""
        return "Set by \(who)\(why). Running jobs go on." + (canLift ? "" : " To lift it, run dibs halt off on your Mac.")
    }

    // How long a hold lasts, as the phone offers it: the span dibs halt --for takes, or nil
    // for until it's lifted (which needs a reason, so agents know why).
    static let holdSpans: [(title: String, span: String?)] = [("15 minutes", "15m"), ("1 hour", "1h"), ("Until I lift it", nil)]

    // One resource's line, as the page's Queues view draws it: who has it now and who waits, by place.
    struct Queue: Identifiable, Hashable {
        var res: String
        var holders: [PageBoard.Job]
        var waiting: [PageBoard.Job]
        var id: String { res }
        // When the last holder should be done, with nobody waiting.
        var clearsAt: Double? { waiting.isEmpty ? holders.compactMap(\.endsAt).max() : nil }
    }

    // A file lease, not a run: every resource it holds is files:<path>.
    static func isLock(_ j: PageBoard.Job) -> Bool { !j.res.isEmpty && j.res.allSatisfy { $0.hasPrefix("files:") } }

    // Every busy resource but files, the longest line first.
    static func queues(_ b: PageBoard?) -> [Queue] {
        var byRes: [String: Queue] = [:]
        for j in b?.jobs ?? [] where !isLock(j) {
            for r in j.res where !r.hasPrefix("files:") {
                var q = byRes[r] ?? Queue(res: r, holders: [], waiting: [])
                if j.waiting { q.waiting.append(j) } else { q.holders.append(j) }
                byRes[r] = q
            }
        }
        return byRes.values.map { q in
            var q = q
            q.waiting.sort { ($0.place ?? .max, $0.queued ?? 0) < ($1.place ?? .max, $1.queued ?? 0) }
            q.holders.sort { ($0.isPaused ? 1 : 0, $0.started ?? 0) < ($1.isPaused ? 1 : 0, $1.started ?? 0) }
            return q
        }
        .sorted { ($1.waiting.count, Plain.name($0.res)) < ($0.waiting.count, Plain.name($1.res)) }
    }

    // The resources every Mac with dibs has, in the order the Mac app lists them.
    static let shared = ["sim", "xcode-build", "test", "playwright", "deploy", "heavy"]

    // The shared resources nobody is using or waiting for.
    static func free(_ b: PageBoard?) -> [String] {
        let busy = Set((b?.jobs ?? []).flatMap(\.res))
        return shared.filter { !busy.contains($0) }
    }

    // File leases, held ones first, then the ones waiting for files someone holds.
    static func locks(_ b: PageBoard?) -> [PageBoard.Job] {
        let all = (b?.jobs ?? []).filter(isLock)
        return all.filter { !$0.waiting }.sorted { ($0.started ?? 0) < ($1.started ?? 0) } + all.filter(\.waiting).sorted { ($0.place ?? .max) < ($1.place ?? .max) }
    }

    // "Lists.swift", "Views/*.swift", "Every file": a lease's files the way the page names them.
    static func fileName(_ res: String) -> String {
        let path = res.hasPrefix("files:") ? String(res.dropFirst(6)) : res
        let parts = path.split(separator: "/").map(String.init)
        guard let last = parts.last else { return path }
        guard last.contains("*") else { return last }
        return parts.dropLast().reversed().first { !$0.contains("*") }.map { "\($0)/\(last)" } ?? "Every file"
    }

    static func files(_ j: PageBoard.Job) -> String {
        let names = j.res.map(fileName)
        return names.count <= 1 ? names.first ?? "" : "\(names[0]) and \(names.count - 1) more"
    }

    // What the board carries about a waiting job that PageBoard leaves out: why it sits at its
    // place (moves) and what kind of wait it is. Read when a job sheet opens.
    struct Extra: Decodable, Sendable {
        var jobs: [Lenient<Detail>]
        var caps: [Lenient<Cap>]?

        struct Detail: Decodable, Sendable {
            var id: Int
            var family: String?
            var startsText: String?
            var est: Double?
            var idleMs: Double?
            var moves: [Lenient<Move>]?
        }

        // An agent the person set to run behind the others (dibs cap).
        struct Cap: Decodable, Sendable, Hashable {
            var who: String
            var prio: String
            var by: String?
        }

        func detail(_ id: Int) -> Detail? { jobs.compactMap(\.value).first { $0.id == id } }
    }

    // Why a job waits, in sentences, from what it's behind to when it should start.
    static func whyWaiting(_ j: PageBoard.Job, _ d: Extra.Detail?, now: Date = .now) -> [String] {
        guard j.waiting else { return [] }
        var out: [String] = []
        if let w = j.waitingFor { out.append("Waiting for \(w.trimmingCharacters(in: CharacterSet(charactersIn: "."))).") }
        else if let b = j.blocked { out.append(b.prefix(1).uppercased() + b.dropFirst() + (b.hasSuffix(".") ? "" : ".")) }
        if let res = j.res.first(where: { !$0.hasPrefix("files:") }), d?.family == nil || d?.family == "line" { out.append(Plain.why(res) + ".") }
        out += (d?.moves ?? []).compactMap(\.value).map(\.sentence)
        if let s = j.startsAt, s > now.timeIntervalSince1970 * 1000 {
            out.append("Should start about \(Date(ms: s).formatted(date: .omitted, time: .shortened)).")
        } else if let t = d?.startsText, t != "unknown", !t.isEmpty {
            out.append(t == "now" ? "Should start any moment." : "Should start in \(t).")
        }
        return out
    }

    // The page calls a running job stuck once it's done nothing this long (IDLE_AFTER in web/app.js).
    static let quietAfter: TimeInterval = 20 * 60

    // A running job that's done nothing for a while: say so, since it may be holding others up.
    static func quiet(_ d: Extra.Detail?) -> String? {
        guard let ms = d?.idleMs, ms / 1000 >= quietAfter else { return nil }
        return "It hasn't done anything for \(Span.of(ms / 1000)). If its agent stopped working on it, stop it so the next one can start."
    }

    // Cancelling a run booked for later: POST, at the act level, after the person confirms.
    static func cancelPath(_ l: PageBoard.Later) -> String { "/api/later/\(l.id)/cancel" }

    // What a device that can act may do to a job, in the order the sheet shows them. The
    // page's job sheet offers the same (web/app.js drawSheet).
    enum Action: Hashable {
        case first, normal, last, pause, resume, stop

        var title: String {
            switch self {
            case .first: "Let it go first"
            case .normal: "Normal place"
            case .last: "Let others go first"
            case .pause: "Pause"
            case .resume: "Resume"
            case .stop: "Stop"
            }
        }

        // The call it makes: POST path and body.
        func call(_ j: PageBoard.Job) -> (path: String, body: JS) {
            switch self {
            case .first: ("/api/jobs/\(j.id)/boost", .object([("prio", .string("urgent"))]))
            case .normal: ("/api/jobs/\(j.id)/boost", .object([("prio", .string("normal"))]))
            case .last: ("/api/jobs/\(j.id)/boost", .object([("prio", .string("low"))]))
            case .pause: ("/api/jobs/\(j.id)/pause", .object([]))
            case .resume: ("/api/jobs/\(j.id)/resume", .object([]))
            // Checked against the state the person saw, so a waiter that started meanwhile isn't stopped.
            case .stop: ("/api/jobs/\(j.id)/stop", .object([("expect", .string(j.waiting ? "waiting" : "running"))]))
            }
        }
    }

    static func actions(_ j: PageBoard.Job) -> [Action] {
        var out: [Action] = []
        if j.prio != "urgent" { out.append(.first) }
        if j.prio == "urgent" || j.prio == "low" { out.append(.normal) }
        if j.prio != "low" { out.append(.last) }
        if !j.waiting { out.append(j.isPaused ? .resume : .pause) }
        out.append(.stop)
        return out
    }

    // The confirmation a stop asks for, as the page words it.
    static func stopTitle(_ j: PageBoard.Job) -> String { j.waiting ? "Take it out of line?" : "Stop this job?" }
    static func stopButton(_ j: PageBoard.Job) -> String { j.waiting ? "Take it out" : "Stop it" }
    static func stopWarning(_ j: PageBoard.Job) -> String {
        j.waiting ? "\(j.who) is told it was taken out, and its command never runs."
            : "This ends \(j.who)'s command and everything it started. It can't be undone."
    }
}

// What this phone may do on the Mac it's looking at: read, act on jobs, or also answer and
// message agents. The Mac decides (the board's canAct and canTalk); talking also needs the
// talking key this phone made when it paired.
enum Level: Equatable {
    case look, act, talk

    static func of(canAct: Bool, canTalk: Bool, hasKey: Bool) -> Level {
        if canTalk && hasKey { return .talk }
        return canAct || canTalk ? .act : .look
    }

    var canAct: Bool { self != .look }
    var canTalk: Bool { self == .talk }
    // Opening a thread clears its unread count on the Mac too, without Face ID, when the phone may act.
    var marksRead: Bool { canAct }

    var title: String {
        switch self {
        case .look: "Look only"
        case .act: "Can act on jobs"
        case .talk: "Can answer and message"
        }
    }

    // What it can't do and how to change that, or nil when it can do everything.
    var limit: String? {
        switch self {
        case .talk: nil
        case .act: "This phone can't answer or message agents. On your Mac, run dibs pair --remote --allow-talk and pair again."
        case .look: "This phone can only look. To answer and message agents from it, run dibs pair --remote --allow-talk on your Mac and pair again."
        }
    }
}
