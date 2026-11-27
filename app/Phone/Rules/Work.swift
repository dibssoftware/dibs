import Foundation

// What the engine says about each agent's work (GET /api/agents, the clarity spec's 2.5): what it's
// for, what it needs, what blocks it, what it's doing, its plan, what it finished, its newest line.
// Shared work items (dibs work, handoffs) come from GET /api/work in the same shape's `items`.
// Every field is optional: a dibs that sends none of this leaves the screens on Picture's fallback.
struct WorkList: Decodable, Sendable {
    var now: Double?
    var agents: [AgentWork]
    var items: [WorkItem]

    enum CodingKeys: String, CodingKey { case now, at, agents, items }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        now = c.lenient(.now) ?? c.lenient(.at)
        agents = (c.lenient(.agents) as [Lenient<AgentWork>]?)?.compactMap(\.value) ?? []
        items = (c.lenient(.items) as [Lenient<WorkItem>]?)?.compactMap(\.value) ?? []
    }

    init(agents: [AgentWork] = [], items: [WorkItem] = []) {
        (self.agents, self.items) = (agents, items)
    }

    func agent(_ to: String) -> AgentWork? { agents.first { $0.to == to } }
}

struct AgentWork: Decodable, Sendable, Hashable {
    struct Said: Decodable, Sendable, Hashable {
        var text: String
        // Which source won (title, plan, post, run, line...): for tests, never shown.
        var from: String?
        var at: Double?
        var since: Double?

        enum CodingKeys: String, CodingKey { case text, from, at, since }

        init(from decoder: Decoder) throws {
            if let s = try? decoder.singleValueContainer().decode(String.self) {
                text = s
                return
            }
            let c = try decoder.container(keyedBy: CodingKeys.self)
            text = c.lenient(.text) ?? ""
            from = c.lenient(.from)
            at = c.lenient(.at)
            since = c.lenient(.since)
        }

        init(_ text: String, from: String? = nil, at: Double? = nil) { (self.text, self.from, self.at) = (text, from, at) }
    }

    struct Need: Decodable, Sendable, Hashable {
        // question (answerable here by id), or ask (a Claude desktop wrap-up, answered only in that app).
        var kind: String?
        var id: String?
        var text: String
        var options: [String]

        enum CodingKeys: String, CodingKey { case kind, id, text, options }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            kind = c.lenient(.kind)
            if let n: Int = c.lenient(.id) { id = String(n) } else { id = c.lenient(.id) }
            text = c.lenient(.text) ?? ""
            options = c.lenient(.options) ?? []
        }
    }

    struct Plan: Decodable, Sendable, Hashable {
        struct Item: Decodable, Sendable, Hashable {
            var text: String
            // done, doing or todo.
            var status: String
            // A doing item's words for what it's doing now ("Parsing hand histories").
            var active: String?

            enum CodingKeys: String, CodingKey { case text, status, active }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                text = c.lenient(.text) ?? ""
                status = Self.status(c.lenient(.status) ?? "todo")
                active = c.lenient(.active)
            }

            init(_ text: String, _ status: String) { (self.text, self.status) = (text, status) }

            // Every tool's words for the three states.
            static func status(_ s: String) -> String {
                switch s {
                case "done", "completed", "complete": "done"
                case "doing", "in_progress", "in-progress", "active": "doing"
                default: "todo"
                }
            }
        }

        var done: Int
        var total: Int
        var from: String?
        var at: Double?
        var items: [Item]
        // Every item done and the plan over an hour old: the engine says so.
        var finished: Bool

        enum CodingKeys: String, CodingKey { case done, total, from, at, items, finished }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            items = (c.lenient(.items) as [Lenient<Item>]?)?.compactMap(\.value) ?? []
            done = c.lenient(.done) ?? items.filter { $0.status == "done" }.count
            total = c.lenient(.total) ?? items.count
            from = c.lenient(.from)
            at = c.lenient(.at)
            finished = c.lenient(.finished) ?? false
        }

        init(items: [Item], at: Double? = nil) {
            self.items = items
            done = items.filter { $0.status == "done" }.count
            total = items.count
            self.at = at
            finished = false
        }
    }

    struct Result: Decodable, Sendable, Hashable {
        var text: String
        var ok: Bool?
        var at: Double
        var from: String?
        var run: Int?

        enum CodingKeys: String, CodingKey { case text, ok, at, from, run }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            text = c.lenient(.text) ?? ""
            ok = c.lenient(.ok)
            at = c.lenient(.at) ?? 0
            from = c.lenient(.from)
            run = c.lenient(.run)
        }

        init(text: String, ok: Bool?, at: Double, from: String? = nil, run: Int? = nil) {
            (self.text, self.ok, self.at, self.from, self.run) = (text, ok, at, from, run)
        }
    }

    struct Details: Decodable, Sendable, Hashable {
        var folder: String?
        var branch: String?
        var model: String?
        var asked: String?
        var started: Double?
        // The last tool call in words: { text, at } as shipped, or a plain string.
        var lastStep: String?
        var jobs: [Int]
        var app: String?

        enum CodingKeys: String, CodingKey { case folder, branch, model, asked, started, lastStep, jobs, app }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            folder = c.lenient(.folder)
            branch = c.lenient(.branch)
            model = c.lenient(.model)
            asked = c.lenient(.asked)
            started = c.lenient(.started)
            lastStep = (c.lenient(.lastStep) as Said?)?.text
            jobs = c.lenient(.jobs) ?? []
            app = c.lenient(.app)
        }
    }

    var to: String
    var parent: String?
    var helpers: [String]
    var forText: Said?
    var state: String?
    var needs: [Need]
    var blocked: Said?
    var now: Said?
    var plan: Plan?
    var results: [Result]
    var latest: Said?
    // How long it's gone without a line worth showing, when the engine says (minutes or since).
    var quiet: Said?
    var decisions: Int?
    var unread: Int?
    var last: Double?
    var details: Details?

    enum CodingKeys: String, CodingKey {
        case to, parent, helpers, forText = "for", state, needs, blocked, now, plan, results, latest, quiet, decisions, unread, last, details
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        to = try c.decode(String.self, forKey: .to)
        parent = c.lenient(.parent)
        helpers = c.lenient(.helpers) ?? []
        forText = c.lenient(.forText)
        state = c.lenient(.state)
        needs = (c.lenient(.needs) as [Lenient<Need>]?)?.compactMap(\.value) ?? []
        blocked = c.lenient(.blocked)
        now = c.lenient(.now)
        plan = c.lenient(.plan)
        results = (c.lenient(.results) as [Lenient<Result>]?)?.compactMap(\.value) ?? []
        latest = c.lenient(.latest)
        if let n: Double = c.lenient(.quiet) { quiet = Said("\(Int(n))", from: "minutes") } else { quiet = c.lenient(.quiet) }
        decisions = c.lenient(.decisions)
        unread = c.lenient(.unread)
        last = c.lenient(.last)
        details = c.lenient(.details)
    }
}

// A shared work item or a handoff, as /api/work lists them (dibs work). The Inbox shows the open
// ones nobody has claimed; the rest are the agents' business.
struct WorkItem: Decodable, Sendable, Hashable, Identifiable {
    var id: String
    var title: String
    var state: String
    var from: String?
    var to: String?
    var owner: String?
    var context: String?
    var at: Double?

    enum CodingKeys: String, CodingKey { case id, title, state, from, to, owner, context, createdAt, at, source }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let n: Int = c.lenient(.id) { id = "w\(n)" } else { id = try c.decode(String.self, forKey: .id) }
        title = c.lenient(.title) ?? ""
        state = c.lenient(.state) ?? "open"
        from = c.lenient(.from)
        to = c.lenient(.to)
        owner = c.lenient(.owner)
        context = c.lenient(.context)
        at = c.lenient(.createdAt) ?? c.lenient(.at)
    }
}

// One finished run, for its details screen (GET /api/runs/<id>).
struct RunDetail: Decodable, Sendable, Hashable {
    var outcome: String?
    var ok: Bool?
    var purpose: String?
    var cmd: String?
    var res: [String]
    var waitedMs: Double?
    var ranMs: Double?
    var code: Int?
    var at: Double?
    var who: String?

    enum CodingKeys: String, CodingKey { case outcome, ok, purpose, cmd, res, waitedMs, ranMs, code, at, who }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        outcome = c.lenient(.outcome)
        ok = c.lenient(.ok)
        purpose = c.lenient(.purpose)
        cmd = c.lenient(.cmd)
        res = c.lenient(.res) ?? []
        waitedMs = c.lenient(.waitedMs)
        ranMs = c.lenient(.ranMs)
        code = c.lenient(.code)
        at = c.lenient(.at)
        who = c.lenient(.who)
    }

    init(recent r: PageBoard.Recent, outcome: String) {
        self.outcome = outcome
        ok = r.ok
        purpose = r.purpose
        cmd = nil
        res = r.res
        waitedMs = nil
        ranMs = r.ms
        code = r.code
        at = r.at
        who = r.who
    }
}

// A choice an agent made without the person, still open for them to look at: a two-way question
// its thread shows it settled. Fine puts it away on this phone; Change is a message.
struct OpenDecision: Decodable, Sendable, Hashable, Identifiable {
    var id: String
    var text: String
    var chose: String?
    var why: String?
    var at: Double
    var cleared: Bool

    enum CodingKeys: String, CodingKey { case id, text, chose, why, at, cleared }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let n: Int = c.lenient(.id) { id = String(n) } else { id = try c.decode(String.self, forKey: .id) }
        text = c.lenient(.text) ?? ""
        chose = c.lenient(.chose)
        why = c.lenient(.why)
        at = c.lenient(.at) ?? 0
        cleared = c.lenient(.cleared) ?? false
    }

    init(id: String, text: String, chose: String?, why: String?, at: Double, cleared: Bool = false) {
        (self.id, self.text, self.chose, self.why, self.at, self.cleared) = (id, text, chose, why, at, cleared)
    }

    // "Decided: move the sessions table on Thursday." from the question and what it chose.
    var sentence: String {
        let base = chose.map { c in text.hasSuffix("?") ? "\(c)." : "\(text.trimmingCharacters(in: .punctuationCharacters)): \(c)." } ?? text
        return base
    }
}

// What waits on the person besides questions (GET /api/pending): polls they haven't voted on and
// notes an agent marked needs-you that they haven't cleared. Questions come from /api/questions.
struct PendingList: Decodable, Sendable {
    var pending: [PendingItem]

    enum CodingKeys: String, CodingKey { case pending }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pending = (c.lenient(.pending) as [Lenient<PendingItem>]?)?.compactMap(\.value) ?? []
    }

    init(pending: [PendingItem]) { self.pending = pending }
}

struct PendingItem: Decodable, Sendable, Hashable, Identifiable {
    // question, poll or note.
    var type: String
    // q12, p3 or m40: what /api/pending/clear takes.
    var id: String
    var who: String
    var at: Double
    var text: String
    var body: String?
    var poll: Poll?

    enum CodingKeys: String, CodingKey { case type, id, who, at, text, body, poll }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = c.lenient(.type) ?? "note"
        id = try c.decode(String.self, forKey: .id)
        who = c.lenient(.who) ?? "an agent"
        at = c.lenient(.at) ?? 0
        text = c.lenient(.text) ?? ""
        body = c.lenient(.body)
        poll = c.lenient(.poll)
    }

    init(type: String, id: String, who: String, at: Double, text: String, body: String? = nil, poll: Poll? = nil) {
        (self.type, self.id, self.who, self.at, self.text, self.body, self.poll) = (type, id, who, at, text, body, poll)
    }
}
