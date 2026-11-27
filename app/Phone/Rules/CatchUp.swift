import Foundation

// While the person was away (3.2): one line per agent, by what it's for, from its results and the
// decisions it made without them, since they last had the app open. Up to four lines; each opens
// that agent. Never counted in the Inbox's number.
enum CatchUp {
    // Away for less than this, there's nothing to catch up on: they just looked.
    static let minAway: TimeInterval = 15 * 60
    static let shown = 4

    struct Line: Hashable, Sendable {
        enum Kind: Hashable, Sendable { case ok, failed, decided }
        var kind: Kind
        var text: String
        var to: String
    }

    struct Summary: Hashable {
        var since: Date
        var lines: [Line]
        var isEmpty: Bool { lines.isEmpty }
    }

    static func summary(since: Date?, agents: [Picture.Agent], decisions: [Inbox.Decision], now: Date = .now) -> Summary? {
        guard let since, now.timeIntervalSince(since) >= minAway else { return nil }
        let after = since.timeIntervalSince1970 * 1000
        var out: [(at: Double, line: Line)] = []
        for a in agents {
            if let r = a.results.first(where: { $0.at > after }) {
                out.append((r.at, Line(kind: r.ok == false ? .failed : .ok, text: join(a.forText, r.text), to: a.to)))
            }
            let mine = decisions.filter { $0.at > after && ($0.thread == a.to || AgentTree.parent(of: $0.thread) == a.to) }
            if let newest = mine.map(\.at).max() {
                out.append((newest, Line(kind: .decided, text: "\(a.forText): \(mine.count) decision\(mine.count == 1 ? "" : "s") made without you", to: a.to)))
            }
        }
        let lines = out.sorted { $0.at > $1.at }.prefix(shown).map(\.line)
        return Summary(since: since, lines: Array(lines))
    }

    // "Poker hand tracker: tests pass, 212 of 212"; a result that has a colon of its own
    // ("Full test suite: failed after 3 min") goes after a dot instead of a second colon.
    static func join(_ agent: String, _ what: String) -> String {
        what.contains(":") ? "\(agent) · \(what)" : "\(agent): \(Picture.lower(what))"
    }
}
