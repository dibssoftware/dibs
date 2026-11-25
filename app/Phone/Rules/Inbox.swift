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
        var name: String
        var message: ThreadMessage
        var id: String { "\(thread)-\(message.id)" }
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
            out += notes.map { Note(thread: t.to, name: name(of: t), message: $0) }
        }
        return out.sorted { $0.message.at > $1.message.at }
    }

    // Every agent with a conversation, the one heard from last first.
    static func agents(_ threads: [AgentThread]) -> [AgentThread] {
        threads.sorted { $0.last > $1.last }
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
