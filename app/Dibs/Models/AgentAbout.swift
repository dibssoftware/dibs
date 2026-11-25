import Foundation

// What an agent is, from dibs 0.0.185's threads (src/about.mjs): read from Claude Code's own
// transcripts, so every agent has one whether or not it ever posts. Every field may be missing.
struct AgentAbout: Decodable, Sendable, Hashable {
    // Claude Code's name for the session: "Safari login button fix".
    var title: String?
    // The folder it works in, and its git branch.
    var project: String?
    var branch: String?
    // "Opus 5.5".
    var model: String?
    // When the session started (ms), main agents only.
    var started: Double?
    // The first thing it was asked, cut to 600 characters.
    var asked: String?
    // Its newest turn, in words: "Run the login tests", "Editing Lists.swift".
    var now: Now?
    // A subagent's type ("Explore", "general-purpose", "Plan") and the brief its lead gave it.
    var kind: String?
    var brief: String?
    var finished: Bool?
    // The main session's title, on a subagent.
    var lead: String?

    struct Now: Decodable, Sendable, Hashable {
        var text: String
        var at: Double?
    }

    enum CodingKeys: String, CodingKey { case title, project, branch, model, started, asked, now, kind, brief, finished, lead }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        title = c.lenient(.title)
        project = c.lenient(.project)
        branch = c.lenient(.branch)
        model = c.lenient(.model)
        started = c.lenient(.started)
        asked = c.lenient(.asked)
        now = c.lenient(.now)
        kind = c.lenient(.kind)
        brief = c.lenient(.brief)
        finished = c.lenient(.finished)
        lead = c.lenient(.lead)
    }

    init(title: String? = nil, project: String? = nil, branch: String? = nil, model: String? = nil, started: Double? = nil, asked: String? = nil,
         now: Now? = nil, kind: String? = nil, brief: String? = nil, finished: Bool? = nil, lead: String? = nil) {
        (self.title, self.project, self.branch, self.model, self.started, self.asked) = (title, project, branch, model, started, asked)
        (self.now, self.kind, self.brief, self.finished, self.lead) = (now, kind, brief, finished, lead)
    }

    // The line that says what this agent is for: the session's title, or a subagent's brief.
    var headline: String? { (brief ?? title).flatMap { $0.isEmpty ? nil : $0 } }

    // "dibs on about", "dibs".
    var place: String? {
        guard let project else { return branch }
        guard let branch, !["main", "master"].contains(branch) else { return project }
        return "\(project) on \(branch)"
    }

    // A subagent's type in a few plain words, so the person knows what it may do.
    static func kindLine(_ kind: String?) -> String? {
        guard let kind, !kind.isEmpty else { return nil }
        switch kind {
        case "Explore": return "Explorer: searches the code, changes nothing"
        case "Plan": return "Planner: works out the steps, changes nothing"
        case "general-purpose": return "Helper: can read, edit and run anything"
        case "claude": return "Helper: can read, edit and run anything"
        case "statusline-setup": return "Sets up Claude Code's status line"
        case "fork": return "A copy of its lead, working on one part"
        default:
            // Plugin agents read "plugin:name".
            let name = kind.split(separator: ":").last.map(String.init) ?? kind
            return "\(name.replacingOccurrences(of: "-", with: " ").capitalizedFirst) agent"
        }
    }

    // "2h 14m", "45m", "under a minute".
    static func span(_ seconds: TimeInterval) -> String {
        let m = Int(seconds / 60)
        if m < 1 { return "under a minute" }
        if m < 60 { return "\(m)m" }
        let h = m / 60
        if h < 24 { return m % 60 == 0 ? "\(h)h" : "\(h)h \(m % 60)m" }
        return "\(h / 24)d \(h % 24)h"
    }
}

// Its open dibs progress task: what it said it's doing and when it'll be done.
struct AgentTask: Decodable, Sendable, Hashable {
    var name: String?
    var text: String
    // doing, overdue or done.
    var state: String
    var at: Double
    var started: Double?
    var eta: Double?
    var posts: Int?

    enum CodingKeys: String, CodingKey { case name, text, state, at, started, eta, posts }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(.name)
        text = c.lenient(.text) ?? ""
        state = c.lenient(.state) ?? "doing"
        at = c.lenient(.at) ?? 0
        started = c.lenient(.started)
        eta = c.lenient(.eta)
        posts = c.lenient(.posts)
    }

    init(name: String?, text: String, state: String, at: Double, started: Double? = nil, eta: Double? = nil, posts: Int? = nil) {
        (self.name, self.text, self.state, self.at, self.started, self.eta, self.posts) = (name, text, state, at, started, eta, posts)
    }

    var overdue: Bool { state == "overdue" }
    var done: Bool { state == "done" }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
