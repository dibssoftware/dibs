import Foundation

// What the phone's two lists show, worked out from /api/threads and /api/questions.
// Plain functions, so the tests can feed them JSON.
enum Inbox {
    // Questions waiting on the person, in the order to answer them: only one-way ones
    // (something that can't be undone) are theirs; an agent settles a two-way one itself.
    static func questions(_ list: QuestionList?) -> [Question] {
        (list?.open ?? []).filter(\.oneWay)
    }

    struct Note: Identifiable, Hashable {
        var thread: String
        var who: Who
        var message: ThreadMessage
        var id: String { "\(thread)-\(message.id)" }
    }

    // Who an agent is, as every screen names it: a main agent (a session) by its name, a
    // subagent by its own name with the main agent it belongs to.
    struct Who: Hashable, Sendable {
        var name: String
        var parent: String?
        // Tells two subagents of one kind apart: "a5d8".
        var tag: String?
        // What it's for, when its session says ("Safari login fix"): shown before its name.
        var title: String? = nil
        // The thread it is, to look its title up by: "web-app/tests#a5d81d".
        var to: String = ""
        // The same agent whatever's been learned about it since.
        static func == (a: Who, b: Who) -> Bool { a.name == b.name && a.parent == b.parent && a.tag == b.tag }
        func hash(into h: inout Hasher) { h.combine(name); h.combine(parent); h.combine(tag) }
        var isSub: Bool { parent != nil }
        // For VoiceOver and one-line places: "tests, subagent of web-app".
        var spoken: String { (title.map { "\($0), " } ?? "") + (parent.map { "\(name), subagent of \($0)" } ?? name) }
    }

    // to: a thread's name or a question's asker ("web-app", "web-app/tests#a5d81d").
    static func who(_ to: String, desk: String? = nil) -> Who {
        guard let parent = AgentTree.parent(of: to) else { return Who(name: to == desk || to == Chat.desk ? "dibs" : to, to: to) }
        let rest = to.dropFirst(parent.count + 1).split(separator: "#", maxSplits: 1)
        return Who(name: rest.first.map(String.init) ?? String(to), parent: parent, tag: rest.count > 1 ? String(rest[1].prefix(4)) : nil, to: to)
    }

    // Notes the person hasn't read: what agents told them that needs no answer, newest
    // first. seen: when the person last opened each thread here, by its name.
    static func unreadNotes(_ threads: [AgentThread], questions: [Question], seen: [String: Double]) -> [Note] {
        let byId = Dictionary(questions.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [Note] = []
        for t in threads.map({ $0.hidingRead(at: seen[$0.to]) }) where t.unread > 0 {
            // dibs counts as unread the agent's newest messages, questions included (src/talk.mjs view).
            let unread = t.messages.filter { $0.from == "agent" && $0.kind != "delivered" }.suffix(t.unread)
            let notes = unread.filter { m in
                m.kind != "question" && Chat.kind(of: m, question: m.questionId.flatMap { byId[$0] }) == .note
            }
            out += notes.map { Note(thread: t.to, who: who(t.to), message: $0) }
        }
        return out.sorted { $0.message.at > $1.message.at }
    }

    // Every agent with a conversation, the one heard from last first.
    static func agents(_ threads: [AgentThread]) -> [AgentThread] {
        threads.sorted { $0.last > $1.last }
    }

    // What needs the person, in the order to deal with it: questions an agent is stopped on
    // now, then the rest by QuestionList's order, then unread notes, newest first.
    enum Item: Identifiable, Hashable {
        case question(Question)
        case note(Note)
        var id: String {
            switch self {
            case let .question(q): "q-\(q.id)"
            case let .note(n): "n-\(n.id)"
            }
        }
    }

    static func items(_ list: QuestionList?, threads: [AgentThread], seen: [String: Double]) -> [Item] {
        let qs = questions(list)
        let notes = unreadNotes(threads, questions: list?.questions ?? [], seen: seen)
        return qs.filter(\.waiting).map(Item.question) + qs.filter { !$0.waiting }.map(Item.question) + notes.map(Item.note)
    }

    // A choice an agent made without asking: a two-way question it settled itself, or one it's
    // settling now (pending), with what it picked. The person overrules one by messaging it.
    struct Decision: Identifiable, Hashable {
        var thread: String
        var who: Who
        var text: String
        var chose: String?
        var why: String?
        var at: Double
        var pending: Bool
        var id: String
    }

    // How far back the Needs you list looks for decisions: a day's is what someone checking
    // in once a day missed; older ones are in each agent's conversation.
    static let decisionsShownFor: TimeInterval = 24 * 3600

    // Decisions the person hasn't seen, newest first: made in the last day, after they last
    // opened that agent's conversation here.
    static func decisions(_ threads: [AgentThread], questions: [Question], seen: [String: Double], now: Date = .now) -> [Decision] {
        let since = now.timeIntervalSince1970 * 1000 - decisionsShownFor * 1000
        var out: [Decision] = []
        for t in threads {
            let after = max(since, seen[t.to] ?? 0)
            for i in conversation(t, questions: questions, desk: nil) where i.at > after {
                let pending = i.kind == .note && i.question?.open == true
                guard i.kind == .decided || pending else { continue }
                out.append(Decision(thread: t.to, who: who(t.to), text: i.text, chose: pending ? i.question?.recommend : i.chose,
                                    why: i.why, at: i.at, pending: pending, id: i.id))
            }
        }
        // Settled ones that never reached a thread (an older dibs): from the question list itself.
        let shown = Set(threads.flatMap { $0.messages.compactMap(\.questionId) })
        for q in questions where q.state == .decided && !shown.contains(q.id) {
            let at = q.answeredAt ?? q.asked, to = q.agent ?? q.who
            guard at > max(since, seen[to] ?? 0) else { continue }
            out.append(Decision(thread: to, who: who(to), text: q.text, chose: q.answer ?? q.recommend, why: q.why, at: at, pending: false, id: "q-\(q.id)"))
        }
        return out.sorted { $0.at > $1.at }
    }

    // dibs's alerts that need the person now (level urgent), newest first. The rest wait on the Mac tab.
    static func urgentAlerts(_ b: PageBoard?) -> [DibsAlert] {
        (b?.alerts ?? []).filter { $0.open && $0.dismissed != true && $0.level == "urgent" }.sorted { $0.since > $1.since }
    }

    // Work one agent handed over that no agent has taken, oldest first: the longer it sits, the
    // likelier the person has to start someone on it.
    static func unclaimed(_ b: PageBoard?) -> [PageBoard.Handoff] {
        (b?.handoffs ?? []).filter { $0.state == "open" }.sorted { ($0.at ?? 0) < ($1.at ?? 0) }
    }

    // Everything on Needs you, in its sections, the most urgent first.
    struct Needs {
        var questions: [Question] = []
        var alerts: [DibsAlert] = []
        var handoffs: [PageBoard.Handoff] = []
        var notes: [Note] = []
        var decisions: [Decision] = []
        // Decisions are there to look over, not to act on, so they don't count.
        var count: Int { questions.count + alerts.count + handoffs.count + notes.count }
        var isEmpty: Bool { count == 0 && decisions.isEmpty }
    }

    static func needs(_ list: QuestionList?, threads: [AgentThread], seen: [String: Double], board: PageBoard?, now: Date = .now) -> Needs {
        let qs = questions(list)
        return Needs(questions: qs.filter(\.waiting) + qs.filter { !$0.waiting }, alerts: urgentAlerts(board), handoffs: unclaimed(board),
                     notes: unreadNotes(threads, questions: list?.questions ?? [], seen: seen),
                     decisions: decisions(threads, questions: list?.questions ?? [], seen: seen, now: now))
    }

    // Which agents the Agents tab lists.
    enum Show: String, CaseIterable, Identifiable {
        case all, working, listening, ended
        var id: String { rawValue }
        var title: String {
            switch self {
            case .all: "All"
            case .working: "Working"
            case .listening: "Listening"
            case .ended: "Ended"
            }
        }

        func matches(_ t: AgentThread) -> Bool {
            switch self {
            case .all: true
            case .working: t.reach == .working || t.reach == .command
            case .listening: t.reach == .listening
            case .ended: t.reach == .ended
            }
        }
    }

    // Does an agent match what the person typed: its name, what it's for, its folder, its task.
    static func matches(_ t: AgentThread, search: String) -> Bool {
        let s = search.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return true }
        let hay = [t.to, t.about?.headline, t.about?.project, t.about?.branch, t.about?.kind, t.task?.name, t.task?.text, t.about?.now?.text]
        return hay.compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(s) }
    }

    // The groups the Agents tab shows: those with a member that matches, keeping only the
    // matching subagents. A session whose every agent has ended goes under Earlier.
    static func agentGroups(_ groups: [AgentGroup], show: Show, search: String) -> (now: [AgentGroup], earlier: [AgentGroup]) {
        let hit = { (t: AgentThread) in show.matches(t) && matches(t, search: search) }
        var now: [AgentGroup] = [], earlier: [AgentGroup] = []
        for var g in groups {
            let mainHit = g.main.map(hit) ?? false
            g.subs = g.subs.filter(hit)
            guard mainHit || !g.subs.isEmpty else { continue }
            let all = (g.main.map { [$0] } ?? []) + g.subs
            if all.allSatisfy({ $0.reach == .ended }) && show != .ended { earlier.append(g) } else { now.append(g) }
        }
        return (now, earlier)
    }

    static func name(of t: AgentThread, desk: String? = nil) -> String {
        Chat.isDesk(t, desk) && t.isMain ? "dibs" : t.name
    }

    // Agents busy right now: at work, or listening with a task still open or a job on the Mac.
    // The one that moved last first.
    static func atWork(_ groups: [AgentGroup], now: Date = .now) -> [AgentThread] {
        let all = groups.flatMap { ($0.main.map { [$0] } ?? []) + $0.subs }
        return all.filter { t in
            guard t.alive, t.about?.finished != true else { return false }
            if t.reach == .working || t.reach == .command { return true }
            return t.reach == .listening && Describe.task(t, now: now).map { !$0.done } == true
        }
        .sorted { (Describe.now($0)?.at ?? $0.last) > (Describe.now($1)?.at ?? $1.last) }
    }

    // What a busy agent is doing, in a line: this minute's step, else its task, else its job.
    static func doing(_ t: AgentThread, board: PageBoard?, now: Date = .now) -> String {
        if let n = Describe.now(t) { return n.text }
        if let k = Describe.task(t, now: now) { return k.text }
        if let j = Describe.jobs(t, board: board, now: now).first { return j }
        let s = state(of: t); return s.prefix(1).uppercased() + s.dropFirst()
    }

    // Its state in one word or two: working, idle, listening, not running.
    static func state(of t: AgentThread) -> String {
        switch t.reach {
        case .listening: "listening"
        case .working: "working"
        case .idle: "idle"
        case .ended: "not running"
        case .command: "working outside Claude Code"
        }
    }

    // The thread's conversation with the person, oldest first: no delivery receipts,
    // no dibs notices, no other agent's messages.
    static func conversation(_ t: AgentThread, questions: [Question], desk: String?) -> [ChatItem] {
        let mine = questions.filter { q in t.messages.contains { $0.questionId == q.id } || (q.agent ?? q.who) == t.to }
        return Chat.items(threads: [t], questions: mine, desk: desk)
    }
}
