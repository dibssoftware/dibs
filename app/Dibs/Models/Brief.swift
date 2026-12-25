import Foundation

// What dibs says needs the person, and how the agents they started are doing (src/brief.mjs): the
// Mac app reads it from `dibs brief --json`, the iPhone app from GET /api/brief. The page, the
// terminal and notifications say the same, because none of them decides for itself. Nil from a dibs
// before it, and the apps work it out from the board as they did.
struct Brief: Decodable, Sendable {
    struct Ask: Decodable, Sendable, Hashable {
        var text: String
        // What the agent said right after asking: "I'd say yes."
        var then: String?
    }

    struct Need: Decodable, Sendable, Identifiable, Hashable {
        // question, poll, note, ask (a question an agent ended its turn on), disk, halt or dibs.
        var kind: String
        var id: String
        var who: String?
        var text: String?
        var all: [Ask]?
        var more: Int?
        var at: Double?
        var questionId: String?
        // dibs's own words for what isn't an agent's.
        var detail: String?
        // A message reaches the agent now: it's at work or listening.
        var hears: Bool?

        enum CodingKeys: String, CodingKey { case kind, id, who, text, all, more, at, questionId, detail, hears }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            kind = try c.decode(String.self, forKey: .kind)
            id = try c.decode(String.self, forKey: .id)
            who = c.lenient(.who)
            text = c.lenient(.text)
            all = c.lenient(.all)
            more = c.lenient(.more)
            at = c.lenient(.at)
            questionId = c.lenient(.questionId) ?? (c.lenient(.questionId) as Int?).map(String.init)
            detail = c.lenient(.detail)
            hears = c.lenient(.hears)
        }

        // The questions in full, one after another, each with what the agent said about it.
        var asked: String {
            var parts = (all ?? []).map { [$0.text, $0.then].compactMap(\.self).joined(separator: " ") }
            if let more, more > 0 { parts.append("And \(more) more question\(more == 1 ? "" : "s") in its thread.") }
            return parts.joined(separator: "\n")
        }
    }

    var needs: [Need]

    enum CodingKeys: String, CodingKey { case needs }

    init(from decoder: Decoder) throws {
        needs = try decoder.container(keyedBy: CodingKeys.self).decode([Need].self, forKey: .needs)
    }
}

extension Needs {
    // The Mac app's cards for what the brief says. Questions agents asked with dibs question are the
    // chat's (Store.asks), so they aren't here too.
    static func items(_ brief: Brief, now: Date, name: (String) -> String = { $0 }) -> [Need] {
        brief.needs.compactMap { n in
            let since = n.at.map { Date(ms: $0) } ?? now, who = n.who.map(name) ?? "An agent"
            switch n.kind {
            case "question": return nil
            case "ask": return Need(kind: .note, id: n.id, title: "\(who) asked you something", detail: n.asked, since: since, thread: n.who)
            case "poll": return Need(kind: .note, id: n.id, title: "\(who) wants your opinion", detail: n.text ?? "", since: since, thread: n.who)
            case "disk": return Need(kind: .disk, id: n.id, title: n.text ?? "This Mac is almost full", detail: n.detail ?? "", since: since)
            case "halt", "dibs": return Need(kind: .broken, id: n.id, title: n.text ?? "", detail: n.detail ?? "", since: since)
            default: return Need(kind: .note, id: n.id, title: "\(who) needs you", detail: n.text ?? "", since: since, thread: n.who)
            }
        }
    }
}
