import Foundation

// What the Jobs screen lists and offers, from the page's board. Plain functions, so the
// tests can feed them JSON.
enum Jobs {
    // Running jobs, longest running first, then paused ones; the line is apart, next first.
    static func running(_ b: PageBoard?) -> [PageBoard.Job] {
        (b?.jobs ?? []).filter { !$0.waiting }.sorted { ($0.isPaused ? 1 : 0, $0.started ?? 0) < ($1.isPaused ? 1 : 0, $1.started ?? 0) }
    }

    static func waiting(_ b: PageBoard?) -> [PageBoard.Job] {
        (b?.jobs ?? []).filter(\.waiting).sorted { ($0.place ?? .max, $0.queued ?? 0) < ($1.place ?? .max, $1.queued ?? 0) }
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

    static func haltDetail(_ h: PageBoard.Halt) -> String {
        let who = h.by.map { $0.hasPrefix("the person") ? "you" : $0 } ?? "you"
        let why = h.reason.map { ": \($0)" } ?? ""
        return "Set by \(who)\(why). Running jobs go on. To lift it, run dibs halt off on your Mac."
    }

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
