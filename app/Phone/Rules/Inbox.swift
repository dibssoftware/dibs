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
        var isSub: Bool { parent != nil }
        // For VoiceOver and one-line places: "tests, subagent of web-app".
        var spoken: String { parent.map { "\(name), subagent of \($0)" } ?? name }
    }

    // to: a thread's name or a question's asker ("web-app", "web-app/tests#a5d81d").
    static func who(_ to: String, desk: String? = nil) -> Who {
        guard let parent = AgentTree.parent(of: to) else { return Who(name: to == desk || to == Chat.desk ? "dibs" : to) }
        let rest = to.dropFirst(parent.count + 1).split(separator: "#", maxSplits: 1)
        return Who(name: rest.first.map(String.init) ?? String(to), parent: parent, tag: rest.count > 1 ? String(rest[1].prefix(4)) : nil)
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

    static func name(of t: AgentThread, desk: String? = nil) -> String {
        Chat.isDesk(t, desk) && t.isMain ? "dibs" : t.name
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
