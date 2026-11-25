import Foundation

// How the phone describes an agent: what it's for, where and how long it's been at it, what
// it's doing this minute, the task it said it's on, and its jobs on the Mac. Plain functions,
// so the tests can feed them JSON.
enum Describe {
    // What it's for, in one line: the session's title, or the brief a subagent was given. With
    // neither (an older dibs, or no transcript), what it was asked, cut short.
    static func headline(_ t: AgentThread) -> String? {
        if let h = t.about?.headline { return h }
        return t.about?.asked.map { firstLine($0, max: 90) }
    }

    // "dibs on about · Opus 5.5 · 2h 14m", what's known of it.
    static func facts(_ t: AgentThread, now: Date = .now) -> String? {
        var parts: [String] = []
        if let place = t.about?.place { parts.append(place) }
        if let model = t.about?.model { parts.append(model) }
        if t.alive, let started = t.about?.started {
            parts.append("up \(AgentAbout.span(now.timeIntervalSince(Date(ms: started))))")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    // What its newest turn is doing, while it's at work: "Editing Lists.swift". A finished or
    // idle agent's last tool call isn't news.
    static func now(_ t: AgentThread) -> AgentAbout.Now? {
        guard t.alive, t.about?.finished != true, t.reach == .working || t.reach == .command, let n = t.about?.now else { return nil }
        return n
    }

    // Its progress task, as the row shows it: "phone-app: build 2 on TestFlight", and when
    // it's due, or that it's late. A task closed more than an hour ago is old news.
    struct Task: Hashable {
        var name: String?
        var text: String
        var due: String?
        var late: Bool
        var done: Bool
    }

    static let doneShownFor: TimeInterval = 3600

    static func task(_ t: AgentThread, now: Date = .now) -> Task? {
        guard let k = t.task, !k.text.isEmpty else { return nil }
        if k.done && now.timeIntervalSince(Date(ms: k.at)) > doneShownFor { return nil }
        let due: String? = k.done ? "done" : k.eta.map { eta in
            let at = Date(ms: eta)
            return k.overdue ? "due \(at.formatted(date: .omitted, time: .shortened)), late" : "due \(at.formatted(date: .omitted, time: .shortened))"
        }
        return Task(name: k.name, text: k.text, due: due, late: k.overdue, done: k.done)
    }

    // Its jobs on the Mac right now, from the board: a session's own under its name, a
    // subagent's by its label. "Running tests for 3m", "Waiting to build, 2nd in line".
    static func jobs(_ t: AgentThread, board: PageBoard?, now: Date = .now) -> [String] {
        myJobs(t, board: board).map { line($0, now: now) }
    }

    static func myJobs(_ t: AgentThread, board: PageBoard?) -> [PageBoard.Job] {
        (board?.jobs ?? []).filter { mine(t, who: $0.who, label: $0.label) }
    }

    // Its progress posts from the last day (GET /api/posts), newest first: a session's own, or
    // a subagent's by its label, the same way its jobs are matched.
    static func posts(_ t: AgentThread, _ all: [ProgressPost]) -> [ProgressPost] {
        all.filter { mine(t, who: $0.who, label: $0.label) }.sorted { $0.at > $1.at }
    }

    // Is a job or post this agent's: a subagent's by its full name or its label under its
    // session; a session's own only when no subagent's label is on it.
    static func mine(_ t: AgentThread, who: String, label: String?) -> Bool {
        if t.isSub { return who == t.to || (who == t.agent && label == t.label) }
        return who == t.agent && ((label ?? "").isEmpty || label == t.agent)
    }

    // One job in a line: "Running tests for 3m", "Waiting to build, 2nd in line".
    static func line(_ j: PageBoard.Job, now: Date = .now) -> String {
        let res = j.res.first ?? ""
        if j.waiting {
            let place = j.place.map { $0 == 1 ? ", next in line" : ", \(Plain.ordinal($0)) in line" } ?? ""
            return AgentThread.doing(res, using: false) + place
        }
        let what = j.isPaused ? "Paused: \(AgentThread.doing(res, using: true).lowercased())" : AgentThread.doing(res, using: true)
        return j.started.map { "\(what) for \(AgentAbout.span(now.timeIntervalSince(Date(ms: $0))))" } ?? what
    }

    // The first line of a long text, cut at a word near max.
    static func firstLine(_ s: String, max: Int) -> String {
        let line = s.split(whereSeparator: \.isNewline).first.map(String.init) ?? s
        // More follows on the next lines: say so.
        guard line.count > max else { return line.count < s.trimmingCharacters(in: .whitespacesAndNewlines).count ? line + "..." : line }
        let cut = line.prefix(max)
        let end = cut.lastIndex(of: " ") ?? cut.endIndex
        return String(cut[..<end]) + "..."
    }
}
