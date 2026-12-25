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
    // likelier the person has to start someone on it. Shared work items (dibs work) nobody claimed
    // count too; h8 and w8 are the same item, listed once.
    static func unclaimed(_ b: PageBoard?, work: WorkList? = nil) -> [PageBoard.Handoff] {
        var out = (b?.handoffs ?? []).filter { $0.state == "open" }
        let have = Set(out.map { number($0.id) })
        for i in work?.items ?? [] where i.state == "open" && i.owner == nil && !have.contains(number(i.id)) {
            out.append(PageBoard.Handoff(id: i.id, title: i.title, context: i.context, from: i.from ?? "an agent", to: i.to, state: "open", at: i.at))
        }
        return out.sorted { ($0.at ?? 0) < ($1.at ?? 0) }
    }

    static func number(_ id: String) -> String { String(id.drop { !$0.isNumber }) }

    // The Inbox (3.2): only what the person has to press a button on, and nobody else will. Its
    // length is the headline, the tab badge and the app icon's badge: the one red number.
    // A Claude desktop wrap-up that asks the person something (/api/agents needs, kind "ask"). dibs
    // can't answer it: the person answers in that app on the Mac, so the row only reads.
    struct Ask: Hashable, Identifiable {
        var to: String
        var text: String
        var options: [String]
        // A message from here reaches it now (Brief): at work, or listening.
        var hears = false
        var id: String { "\(to)|\(text)" }
    }

    static func asks(_ work: WorkList?) -> [Ask] {
        (work?.agents ?? []).flatMap { a in
            a.needs.filter { $0.kind == "ask" && !$0.text.isEmpty }.map { Ask(to: a.to, text: $0.text, options: $0.options) }
        }
    }

    // Polls the person hasn't voted on and needs-you notes they haven't cleared: the engine's
    // /api/pending, else the same read from the threads (a dibs without it, and the demo).
    // Questions are left out: they come from /api/questions and show once. A note (something only
    // the person can do) before a poll (an opinion), as the Mac ranks them; oldest first within each.
    static func pending(_ list: PendingList?, threads: [AgentThread]) -> [PendingItem] {
        let ranked: (PendingItem, PendingItem) -> Bool = { ($0.type == "note" ? 0 : 1, $0.at) < ($1.type == "note" ? 0 : 1, $1.at) }
        if let list { return list.pending.filter { $0.type == "poll" || $0.type == "note" }.sorted(by: ranked) }
        var out: [PendingItem] = []
        for t in threads {
            for m in t.messages where m.from == "agent" {
                if let p = m.poll, !p.closed, p.mine.isEmpty {
                    out.append(PendingItem(type: "poll", id: p.id, who: t.to, at: m.at, text: p.question ?? m.text, poll: p))
                } else if m.badge == "needs-you", m.cleared == nil, m.poll == nil {
                    out.append(PendingItem(type: "note", id: "m\(m.id.drop { !$0.isNumber })", who: t.to, at: m.at, text: m.summary ?? m.text, body: m.body))
                }
            }
        }
        return out.sorted(by: ranked)
    }

    struct Needs {
        var questions: [Question] = []
        var asks: [Ask] = []
        var pending: [PendingItem] = []
        var alerts: [DibsAlert] = []
        var handoffs: [PageBoard.Handoff] = []
        // Not counted, not listed in the Inbox: pinned in each conversation and in the catch-up.
        var decisions: [Decision] = []
        var count: Int { questions.count + asks.count + pending.count + alerts.count + handoffs.count }
        var isEmpty: Bool { count == 0 }
        var rows: [Row] { questions.map(Row.question) + asks.map(Row.ask) + pending.map(Row.pending) + alerts.map(Row.alert) + handoffs.map(Row.handoff) }
    }

    // One Inbox row, in the order to deal with them: questions (one an agent is stopped on first),
    // urgent alerts, then work nobody took.
    enum Row: Identifiable, Hashable {
        case question(Question)
        case ask(Ask)
        case pending(PendingItem)
        case alert(DibsAlert)
        case handoff(PageBoard.Handoff)

        var id: String {
            switch self {
            case let .question(q): "q-\(q.id)"
            case let .ask(a): "k-\(a.id)"
            case let .pending(p): "p-\(p.id)"
            case let .alert(a): "a-\(a.id)"
            case let .handoff(h): "h-\(h.id)"
            }
        }
    }

    static func needs(_ list: QuestionList?, threads: [AgentThread], seen: [String: Double], board: PageBoard?, work: WorkList? = nil,
                      pending waiting: PendingList? = nil, brief: Brief? = nil, now: Date = .now) -> Needs {
        if let brief { return needs(brief, list, threads: threads, seen: seen, pending: waiting, now: now) }
        let qs = questions(list)
        return Needs(questions: qs.filter(\.waiting) + qs.filter { !$0.waiting }, asks: asks(work), pending: pending(waiting, threads: threads),
                     alerts: urgentAlerts(board), handoffs: unclaimed(board, work: work),
                     decisions: decisions(threads, questions: list?.questions ?? [], seen: seen, now: now))
    }

    // The same from a dibs that decides it itself (GET /api/brief): only its items, each with the
    // fuller record the rows already read. Work agents hand each other is theirs to settle.
    static func needs(_ brief: Brief, _ list: QuestionList?, threads: [AgentThread], seen: [String: Double], pending waiting: PendingList?, now: Date) -> Needs {
        let asked = Set(brief.needs.compactMap(\.questionId)), ids = Set(brief.needs.map(\.id))
        let qs = (list?.questions ?? []).filter { asked.contains($0.id) }
        let alerts = brief.needs.filter { ["disk", "halt", "dibs"].contains($0.kind) }.map { n in
            DibsAlert(id: n.id, cause: n.kind == "disk" ? "disk" : "dibs", level: "urgent", title: n.text ?? "", fix: n.detail ?? "", since: n.at ?? now.timeIntervalSince1970 * 1000)
        }
        return Needs(questions: qs.filter(\.waiting) + qs.filter { !$0.waiting },
                     asks: brief.needs.filter { $0.kind == "ask" }.map { Ask(to: $0.who ?? "", text: $0.asked, options: [], hears: $0.hears == true) },
                     pending: pending(waiting, threads: threads).filter { ids.contains($0.id) }, alerts: alerts,
                     decisions: decisions(threads, questions: list?.questions ?? [], seen: seen, now: now))
    }

    // At most this many answers sit on an Inbox row; with more, the recommended one and "More answers".
    static let inlineOptions = 2

    // The answers a question's Inbox row shows, recommended first: both when it has two, else the
    // recommended one alone (or the first) with the rest behind "More answers".
    static func inline(_ q: Question) -> (shown: [String], more: Bool) {
        let all = answers(q)
        let first = q.recommend.flatMap { r in all.contains(r) ? r : nil } ?? all.first
        let ordered = all.filter { $0 == first } + all.filter { $0 != first }
        if ordered.count <= inlineOptions { return (ordered, false) }
        return (Array(ordered.prefix(1)), true)
    }

    // A question's answers: its own options, or Yes and No for one asked without options in
    // words that take a yes or a no, so it's answered in one tap without opening it.
    static func answers(_ q: Question) -> [String] {
        if let o = q.options, !o.isEmpty { return o }
        return Timeline.yesNo(q.text) ? ["Yes", "No"] : []
    }

    static func name(of t: AgentThread, desk: String? = nil) -> String {
        Chat.isDesk(t, desk) && t.isMain ? "dibs" : t.name
    }

    // Its state in a word: Working, Ready, Idle, Ended (3.3; "listening" read as "it hears me").
    static func state(of t: AgentThread) -> String { Picture.State.of(t.reach).word }

    // The thread's conversation with the person, oldest first: no delivery receipts,
    // no dibs notices, no other agent's messages.
    static func conversation(_ t: AgentThread, questions: [Question], desk: String?) -> [ChatItem] {
        let mine = questions.filter { q in t.messages.contains { $0.questionId == q.id } || (q.agent ?? q.who) == t.to }
        return Chat.items(threads: [t], questions: mine, desk: desk)
    }
}
